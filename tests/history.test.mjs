import test from 'node:test'
import assert from 'node:assert/strict'
import {gatedSegments, timelineFor, wordPositions, setting, remember} from '../docs/history.js'
import {wav} from '../docs/gate.js'

test('selection replay retains original time after silence and across ten-second reads',async()=>{
  const frames=Array.from({length:550},(_,i)=>new Int16Array(320).fill(
    (i>=50 && i<60) || (i>=499 && i<505) ? 4000 : 0))
  const audio=wav(frames)
  const signal=new AbortController().signal
  const segments=await gatedSegments(audio,-38,signal)
  assert.deepEqual(segments.map(s=>s.offset),[27/50,476/50])
  assert.deepEqual(segments.map(s=>s.audio.size-44),[(160-27)*640,(550-476)*640])
  assert.deepEqual(await gatedSegments(audio,0,signal),[])
  assert.equal(audio.size,550*640+44)
})

test('ungated passes overlap gated clips without adding playback time or dropping short gate changes',()=>{
  const item=(kind,offset,durationMs,gateChanges)=>({info:{kind,offset,durationMs,gateChanges,trackId:'a'}})
  const review=timelineFor([item('track',0,1000,[[0,-38],[10,-40],[12,-35]]),
    item('background',0,2000),item(undefined,30,500),item('track',50,1000,[[0,-35]])])
  assert.equal(review.length,2)
  assert.deepEqual(review.intervals.map(e=>e.start),[0,.6])
  assert.deepEqual(review.gates.map(g=>g.time),[0,.2,.24])
})

test('word labels stay ordered, avoid collisions and leave isolated timings unchanged',()=>{
  const words=[{x:40,size:20},{x:41,size:20},{x:110,size:15}]
  const positions=wordPositions(words,130)
  assert.equal(positions[2],110)
  assert.equal(positions[1]-positions[0],24)
  assert.deepEqual(wordPositions(words,50),[0,24,48])
  assert.deepEqual(wordPositions([],100),[])
})

test('preference reads preserve false and zero and reject corrupt or out-of-range values',t=>{
  const values=new Map()
  const prior=Object.getOwnPropertyDescriptor(globalThis,'localStorage')
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    getItem:key=>values.get(key),setItem:(key,value)=>values.set(key,value)}})
  t.after(()=>prior?Object.defineProperty(globalThis,'localStorage',prior):delete globalThis.localStorage)
  remember('words',false)
  remember('gate',0)
  assert.equal(setting('words',true),false)
  assert.equal(setting('gate',-38,-70,0),0)
  remember('gate',1)
  assert.equal(setting('gate',-38,-70,0),-38)
  values.set('together.gate','broken')
  assert.equal(setting('gate',-38,-70,0),-38)
})

import {backgroundInsertions} from '../docs/speech.js'
const passage=(key,text,offset,starts)=>({key,text,offset,ranges:starts?.map(t=>[t,t+100])})
test('quiet speech appears between loud words, including across independent pass clocks',()=>{
  const turn=passage('row','Start LOUD, again.',19000,[0,1000,3000])
  const pass=passage('background','loud very quiet again',20000,[0,400,1000,2100])
  const insert=backgroundInsertions(pass,[turn])
  assert.deepEqual(insert.map(i=>[i.key,i.word,i.index]),[['row','very',2],['row','quiet',2]])
  assert.deepEqual(backgroundInsertions(pass,[passage('row','Start loud very quiet again',19000,[0,1000,1400,2000,3100])]),[])
})
test('repeated words match the right time and late quiet speech stays on its own speaker turn',()=>{
  const turns=[passage('a','yes',0,[200]),passage('b','yes now',10000,[200,2000])]
  const pass=passage('p','yes soft now later',10000,[200,500,2000,3600])
  assert.deepEqual(backgroundInsertions(pass,turns).map(i=>[i.key,i.index]),[['b',1],['b',2]])
  assert.deepEqual(backgroundInsertions(passage('p','yes',30000,[200]),turns).map(i=>i.key),['b'])
})
test('matching words anchor insertions even when word timestamps are unavailable',()=>{
  const pass=passage('pass','before hello soft world after',0)
  const row=passage('row','hello world',0)
  assert.deepEqual(backgroundInsertions(pass,[row]).map(i=>i.index),[0,1,2])
})

import {replayButton,audioReplayButton,stopReplay} from '../docs/history.js'
test('paired replay resets both controls on completion, interruption and manual stop',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const players=[]
  globalThis.Audio=class {
    duration=2
    currentTime=0
    constructor(){players.push(this)}
    play(){this.onplaying()}
    pause(){this.paused=true}
    removeAttribute(){}
    load(){}
  }
  globalThis.document={createElement:()=>({
    getAttribute(key){return this[key]},
    setAttribute(key,value){this[key]=String(value)}
  })}
  t.after(()=>{stopReplay();delete globalThis.Audio;delete globalThis.document})
  const target={textContent:'Final'}
  const text=replayButton([{atMs:0,text:'First'},{atMs:100,text:'Final'}],target)
  const audio=audioReplayButton(text,'test.wav')
  function stopped(){
    assert.equal(text.textContent,'▶ Text')
    assert.equal(audio.textContent,'▶ Audio')
    assert.equal(target.textContent,'Final')
    assert.equal(players.at(-1).paused,true)
  }
  text.onclick()
  await audio.onclick()
  t.mock.timers.tick(1000)
  assert.equal(text.textContent,'■ Stop')
  assert.equal(audio.textContent,'■ Stop')
  const oldEnd=players.at(-1).onended
  oldEnd()
  stopped()
  for (const event of ['onpause','onended']) {
    await audio.onclick()
    text.onclick()
    oldEnd()
    assert.equal(target.textContent,'First')
    players.at(-1)[event]()
    stopped()
  }
  for (const button of [audio,text]) {
    text.onclick()
    await audio.onclick()
    await button.onclick()
    stopped()
  }
  await audio.onclick()
  text.onclick()
  t.mock.timers.tick(3000)
  stopped()
})

import {revisionLevels,waveformWindow} from '../docs/history.js'
test('revision RMS uses raw PCM energy for overlapping, clipped and missing ranges',()=>{
  const samples=new Int16Array(640)
  samples.fill(16384,320)
  const levels=revisionLevels(samples,[
    {startMs:0,endMs:20},{startMs:20,endMs:42},{startMs:0,endMs:40},
    {startMs:50,endMs:60},{startMs:1,endMs:1},{}
  ])
  assert.equal(levels[0],-Infinity)
  assert.equal(levels[1].toFixed(1),'-6.0')
  assert.equal(levels[2].toFixed(1),'-9.0')
  assert.deepEqual(levels.slice(3),[null,null,null])
})
test('waveform pinch keeps pointer time stable and pans within recording bounds',()=>{
  assert.deepEqual(waveformWindow(0,40,40,.75,.5),{left:15,span:20})
  assert.deepEqual(waveformWindow(15,20,40,.75,2),{left:0,span:40})
  assert.deepEqual(waveformWindow(10,20,40,.5,1,.25),{left:15,span:20})
  assert.deepEqual(waveformWindow(10,20,40,.5,1,-2),{left:0,span:20})
  assert.deepEqual(waveformWindow(10,20,40,.5,1,2),{left:20,span:20})
  assert.deepEqual(waveformWindow(0,2,40,.5,.1),{left:.5,span:1})
})
