import test from 'node:test'
import assert from 'node:assert/strict'
import {Gate, wav} from '../docs/gate.js'

test('rejects short spikes, keeps pre-roll, splits on pauses and flushes on mute', async () => {
  const events = []
  const gate = new Gate(e => events.push(e))
  const push = (n,x=0) => {
    for (let i=0;i<n;i++) gate.push(new Int16Array(320).fill(x),-38)
  }
  push(50)
  push(2,5000)
  push(10)
  assert.equal(events.length,0)
  push(10,5000)
  push(8)
  push(10,5000)
  push(18)
  push(80)
  assert.deepEqual(events.filter(e=>typeof e === 'string'),['start','word','word','end'])
  const frames = events.filter(e=>typeof e !== 'string')
  assert.equal(frames.length,51)
  const audio = new DataView(await wav(frames).arrayBuffer())
  assert.equal(audio.getUint32(24,true),16000)
  assert.equal(audio.getUint32(40,true),51*640)
  push(5,5000)
  gate.finish()
  assert.deepEqual(events.filter(e=>typeof e === 'string').slice(-3),['start','word','end'])
})

import {PeakHistory,peakStyle} from '../docs/gate.js'
test('3-second meter preserves transient peaks and flushes partial bars', () => {
  const history = new PeakHistory()
  assert.equal(history.push(1),false)
  assert.equal(history.push(0),true)
  assert.equal(history.bars.at(-1),1)
  for (let i=0;i<48;i++) history.push(0.03)
  assert.equal(history.recent,1)
  history.push(0.03)
  history.push(0.03)
  assert.equal(history.recent,0.03)
  for (let i=0;i<98;i++) history.push(0)
  assert.equal(history.bars.length,75)
  assert.equal(history.bars[0],1)
  history.push(0.25)
  history.flush()
  assert.equal(Math.max(...history.bars),0.25)
})

import {wer,trim} from '../docs/speech.js'
test('WER normalizes punctuation and counts insertions, deletions and substitutions',()=>{
  assert.equal(wer("It's working!",'its WORKING'),0)
  assert.equal(wer('one two three','one four'),2/3)
  assert.equal(wer('one','one two three'),2)
  assert.equal(wer('','test'),null)
})
test('trim changes a copy, preserving the source and configurable pause lengths',()=>{
  const source = Array.from({length:120},(_,i)=>new Int16Array(320).fill(i<10 || i>=100 ? 5000 : 0))
  assert.equal(trim(source,-38,200).length,45)
  assert.equal(trim(source,-38,2000).length,120)
  assert.equal(trim(source,-5,200).length,0)
  assert.equal(source.length,120)
})

test('peak heights follow a decibel scale with yellow and red warnings',()=>{
  assert.equal(peakStyle(0).height,0)
  assert.equal(peakStyle(10**(-35/20)).height,50)
  assert.equal(peakStyle(10**(-11/20)).color,'hot')
  assert.equal(peakStyle(10**(-2/20)).color,'limit')
  assert.equal(peakStyle(1.2).height,100)
})

import {groupClips,firstCoverage} from '../docs/history.js'
test('groups clips by conversation ID, retains older ungrouped takes and sorts turns',()=>{
  const clip=(id,time)=>({time,info:{speaker:'Guest',conversation:{name:'Dinner',id,startedAt:1}}})
  const groups=groupClips([clip('a',2),clip('b',3),clip('a',1),{time:4,info:{}},{time:5,info:{speaker:'Host'}}])
  assert.equal(groups.length,4)
  assert.deepEqual(groups.find(g=>g.key==='a').items.map(item=>item.time),[1,2])
  assert(groups.some(g=>g.key==='legacy'))
  assert(groups.some(g=>g.key==='examples'))
})
test('lag requires a revision that arrives after submission and covers the chunk end',()=>{
  const chunk={atMs:125,startMs:0,endMs:160}
  const revisions=[{atMs:100,startMs:0,endMs:160},{atMs:160,startMs:0,endMs:100},
                   {atMs:240,startMs:0,endMs:260},{atMs:360,startMs:0,endMs:350}]
  assert.equal(firstCoverage(chunk,revisions).atMs,240)
  assert.equal(firstCoverage({...chunk,endMs:400},revisions),undefined)
})
