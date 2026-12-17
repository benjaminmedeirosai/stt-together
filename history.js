import {postAudio} from './speech.js?v=6cf5050eff5e'
import {wav,liveGate,frameLevel} from './gate.js?v=9d5716ad2c60'

export function setting(key,fallback,min,max) {
  try {
    const value=JSON.parse(localStorage.getItem('together.'+key))
    if (typeof value!==typeof fallback) return fallback
    if (typeof value==='number' && !(Number.isInteger(value) && value>=min && value<=max)) return fallback
    return value
  } catch { return fallback }
}
export function remember(key,value) {
  try { localStorage.setItem('together.'+key,JSON.stringify(value)) } catch {}
}

const sec = value => (value/1000).toFixed(2)+' s'
const interval = part => (part.startMs/1000).toFixed(2)+'–'+sec(part.endMs)
const element = (tag,text,cls='')=>{
  const el=document.createElement(tag)
  el.textContent=text
  el.className=cls
  return el
}
export function groupClips(items) {
  const groups=new Map()
  for (const item of items) {
    const {conversation,speaker} = item.info
    const key = conversation?.id || (speaker ? 'legacy' : 'examples')
    if (!groups.has(key)) groups.set(key,{
      key, name:conversation?.name || (speaker?'Earlier room clips':'Earlier recordings'),
      room:conversation?.roomId?.slice(0,6),roomName:conversation?.roomName,
      date:conversation?.startedAt || item.time*1000,items:[]
    })
    groups.get(key).items.push(item)
  }
  for (const group of groups.values()) {
    group.items.sort((a,b)=>group.key==='examples'? b.time-a.time : a.time-b.time)
  }
  return [...groups.values()].sort((a,b)=>b.date-a.date)
}

export function firstCoverage(chunk, revisions) {
  return revisions.find(r=>r.endMs>=chunk.endMs && r.startMs<chunk.endMs && r.atMs>=chunk.atMs)
}

function table(headers,rows) {
  const wrapper=element('div','','scrollTable')
  const t=document.createElement('table')
  const head=t.createTHead().insertRow()
  for (const h of headers) head.append(element('th',h))
  const body=t.createTBody()
  for (const cells of rows) {
    const tr=body.insertRow()
    for (const value of cells) tr.insertCell().append(value)
  }
  wrapper.append(t)
  return wrapper
}

export function rangePlayer(player) {
  let timer, end
  const reset=()=>{clearTimeout(timer); end=null}
  function check() {
    clearTimeout(timer)
    if (end===null || player.paused) return
    const remaining=(end-player.currentTime)/player.playbackRate
    if (remaining<=0.005) {
      player.pause()
      reset()
    } else timer=setTimeout(check,Math.max(5,remaining*1000))
  }
  player.addEventListener('playing',check)
  player.addEventListener('ratechange',check)
  player.addEventListener('pause',reset)
  player.addEventListener('pointerdown',reset)
  reset()
  return async (from,to)=>{
    reset()
    player.currentTime=from
    end=to
    await player.play()
    check()
  }
}

// A paragraph owns one replay. Either control can join it or stop it.
// When both are active, audio owns the end time, including the gate's tail.
let activeReplay
export function stopReplay() {
  const replay=activeReplay
  if (!replay) return
  activeReplay=null
  clearTimeout(replay.timer)
  clearTimeout(replay.watchdog)
  if (replay.audio) {
    const audio=replay.audio
    audio.onended=audio.onpause=audio.onerror=audio.onplaying=null
    audio.pause()
    audio.removeAttribute('src')
    audio.load()
    setPlaying(replay.sound,false,'Audio')
  }
  if (replay.restore) {
    setPlaying(replay.text,false,'Text')
    replay.restore()
  }
}
function setPlaying(button,playing,label) {
  button.textContent=playing?'■ Stop':'▶ '+label
  button.setAttribute('aria-pressed',playing)
  button.title=playing?'Stop replay':label==='Audio'?'Play recorded audio':'Replay caption revisions'
}
function joinReplay(text,control) {
  if (control.getAttribute('aria-pressed')==='true') {
    stopReplay()
    return
  }
  if (activeReplay?.text!==text) stopReplay()
  return activeReplay??={text}
}
export function audioReplayButton(text,url) {
  const button=element('button','')
  setPlaying(button,false,'Audio')
  button.onclick=async()=>{
    const replay=joinReplay(text,button)
    if (!replay) return
    const audio=replay.audio=new Audio(url)
    audio.loop=false
    replay.sound=button
    setPlaying(button,true,'Audio')
    const finish=()=>{ if (activeReplay===replay) stopReplay() }
    const fail=()=>{
      if (activeReplay!==replay) return
      stopReplay()
      button.textContent='Retry audio'
    }
    audio.onpause=audio.onended=finish
    audio.onerror=fail
    replay.watchdog=setTimeout(fail,10000)
    audio.onplaying=()=>{
      if (activeReplay!==replay) return
      clearTimeout(replay.watchdog)
      // Local WAVs have a known length. Recover even if ended never fires.
      const remaining=audio.duration-audio.currentTime
      replay.watchdog=setTimeout(finish,Number.isFinite(remaining)?remaining*1000+750:62000)
    }
    try { await audio.play() } catch { fail() }
  }
  return button
}
export function replayButton(revisions,target,restore) {
  const button=element('button','','textReplay')
  setPlaying(button,false,'Text')
  button.onclick=()=>{
    if (!revisions.length) return
    const replay=joinReplay(button,button)
    if (!replay) return
    const original=target.textContent
    replay.restore=restore || (()=>{ target.textContent=original })
    const start=performance.now()-revisions[0].atMs
    let index=0
    setPlaying(button,true,'Text')
    function step() {
      if (activeReplay!==replay) return
      target.textContent=revisions[index++].text
      if (index===revisions.length) {
        replay.timer=setTimeout(()=>{
          if (activeReplay===replay && !replay.audio) stopReplay()
        },500)
      } else {
        replay.timer=setTimeout(step,Math.max(0,start+revisions[index].atMs-performance.now()))
      }
    }
    step()
  }
  return button
}

// Apple revisions often overlap. Sum PCM energy once, then measure the
// precise range behind each play button without averaging logarithmic dB.
export function revisionLevels(samples,revisions) {
  const energy=new Float64Array(samples.length+1)
  for (let i=0;i<samples.length;i++) energy[i+1]=energy[i]+samples[i]*samples[i]
  return revisions.map(({startMs,endMs})=>{
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return null
    const start=Math.max(0,Math.round(startMs*16))
    const end=Math.min(samples.length,Math.round(endMs*16))
    if (end<=start) return null
    return 10*Math.log10((energy[end]-energy[start])/(end-start)/32768**2)
  })
}
const formatLevel=db=>db==null?'—':db===-Infinity?'−∞':db.toFixed(1)

export function analysis(info,url,playRange) {
  const detail=element('section','','analysis')
  const controller=new AbortController()
  detail.dispose=()=>{
    if (detail.querySelector('.textReplay[aria-pressed=true]')) stopReplay()
    controller.abort()
  }
  if (!info.revisions) {
    detail.hidden=true
    return detail
  }
  detail.append(heading('h4','Transcript revisions',info.revisions))
  const play=part=>{
    if (!Number.isFinite(part.endMs) || part.endMs<=part.startMs) return '—'
    const button=element('button','▶ '+interval(part),'playPart')
    button.onclick=async()=>{
      try { await playRange(part.startMs/1000,part.endMs/1000) }
      catch { button.textContent='Audio unavailable' }
    }
    return button
  }
  fetch(url+'?trace',{signal:controller.signal}).then(response=>response.json()).then(({revisions})=>{
    if (revisions.length>1) {
      const output=element('p')
      detail.append(replayButton(revisions,output),output)
    }
    const levels=revisions.map(()=>element('span','—'))
    detail.append(table(['At','Result','Audio','RMS (dBFS)','Transcript'],revisions.map((r,i)=>[
      sec(r.atMs),r.final===true?'Final':r.final===false?'Partial':'Update',play(r),levels[i],r.text || '—'
    ])))
    // Use the saved clip even when the full mic track has missing parts.
    fetch(url,{signal:controller.signal}).then(response=>{
      if (!response.ok) throw Error('Clip unavailable')
      return response.arrayBuffer()
    }).then(wav=>{
      const values=revisionLevels(new Int16Array(wav,44),revisions)
      levels.forEach((cell,i)=>cell.textContent=formatLevel(values[i]))
    }).catch(()=>{
      if (!controller.signal.aborted) detail.append(element('p','Clip levels unavailable.'))
    })
  }).catch(()=>{
    if (!controller.signal.aborted) detail.append(element('p','Unable to load transcript revisions.'))
  })
  return detail
}

const definitions = {
  History: 'Recordings live on the device that handled transcription. Refresh loads newly saved audio. Conversation labels are private to this browser.',
  Conversation: 'A named session in a room. Choose a speaker to review their recorded microphone audio in order. Muted time is skipped.',
  Waveform: 'Bars show the highest 20 ms RMS level in each pixel. The orange dotted line tracks the recorded gate. Hover for the 20 ms RMS at the pointer. Otherwise the readout follows playback. Pinch or use + and − to zoom in time. Scroll sideways to pan. Use dBFS to change the vertical range. Words toggles labels. Scroll the words horizontally to read dense passages. Lines point to each word’s start. Tap a word to seek. ≈ means estimated. Drag to select audio and try a different gate. Background shows ungated passes, including speech also in Clips.',
  'Audio transcript': 'Apple Speech reads the selected speaker’s saved audio, including quiet gaps. Live captions use a separate stream for each clip. This file pass processes up to a minute at once, splitting longer audio near quiet points. The result is temporary and leaves live captions unchanged.',
  Clips: 'A live clip starts after 60 ms above the gate and includes up to half a second of lead-in. It ends after two seconds at least 5 dB below the gate or about 55 seconds of audio.',
  'Transcript revisions': 'Apple updates its best guess as more speech arrives. Partial text can change. Final text commits a section. At measures time since the Mac opened the stream. Audio plays the range Apple reported for that update. RMS measures average signal power over that same audio range in dBFS.',
  'Reference text': 'Enter what you heard to measure word error against the recognized text. A lower percentage means fewer missing, extra or substituted words.',
}

function heading(tag,title,count) {
  const el=element(tag,title+(count==null?' ':' · '+count+' '))
  const help=element('button','?','help')
  help.dataset.help=title
  help.setAttribute('aria-label','About '+title)
  el.append(help)
  return el
}
export function setupHelp(dialog) {
  dialog.querySelector('button').onclick=()=>dialog.close()
  document.addEventListener('click',event=>{
    const topic=event.target.closest('[data-help]')?.dataset.help
    if (!topic) return
    event.preventDefault()
    dialog.querySelector('h2').textContent=topic==='History'?'History guide':topic
    const body=dialog.querySelector('#definitions')
    body.replaceChildren()
    for (const [title,text] of Object.entries(definitions)) {
      if (topic!=='History' && title!==topic) continue
      if (topic==='History' && title!=='History') body.append(element('h3',title))
      body.append(element('p',text))
    }
    dialog.showModal()
    dialog.scrollTop=0
  })
}

const clock = seconds => Math.floor(seconds/60)+':'+String(Math.floor(seconds%60)).padStart(2,'0')
const duration = item => item.info.durationMs/1000
const textFor = item => item.info.transcript || item.sentence ||
  (item.info.transcript===''?'No speech detected':'No transcript')

// Build one playback timeline from saved mic parts. For older speakers concatenate
// only the actual clips. Never synthesize silence from wall-clock timestamps.
export function timelineFor(items) {
  const parts=items.filter(item=>item.info.kind==='track')
  const clips=items.filter(item=>item.info.kind!=='track')
  const sessions=new Map()
  for (const part of parts) {
    const key=part.info.trackId
    if (!sessions.has(key)) sessions.set(key,[])
    sessions.get(key).push(part)
  }
  const sources=parts.length?[...sessions.values()].flatMap(parts=>parts.sort((a,b)=>a.info.offset-b.info.offset)):clips
  let length=0
  const changes=[]
  const positions=new Map()
  for (const item of sources) {
    const {trackId,offset}=item.info
    const key=parts.length?trackId:item.id
    if (!positions.has(key)) positions.set(key,[])
    positions.get(key).push({start:length,offset:(offset||0)/50,size:duration(item)})
    for (const [frame,db] of item.info.gateChanges || []) {
      if (changes.at(-1)?.db!==db) changes.push({time:length+frame/50,db})
    }
    length+=duration(item)
  }
  // Early comparison recordings counted the last frame after closing the pass.
  const shifted=new Set(clips.filter(i=>i.info.kind==='background' && i.info.offset===-1).map(i=>i.info.trackId))
  const intervals=clips.map(item=>{
    const adjust=item.info.kind==='background' && shifted.has(item.info.trackId)?1:0
    const pos=parts.length?(item.info.offset+adjust)/50:0
    const spans=positions.get(parts.length?item.info.trackId:item.id)
    const span=spans?.find(s=>pos>=s.offset && pos<s.offset+s.size-0.00001)
    const start=span?span.start+pos-span.offset:null
    return {item,start,end:start===null?null:start+duration(item)}
  })
  const gates=changes
  if (!changes.length) {
    for (const {item,start} of intervals) {
      if (item.info.kind==='background') continue
      const db=item.info.threshold
      if (start!==null && Number.isFinite(db) && gates.at(-1)?.db!==db)
        gates.push({time:start,db,estimated:true})
    }
  }
  return {sources,intervals,length,gates,full:!!parts.length}
}

async function loadWave(sources,length,read,signal) {
  const pcm=[], bins=[]
  for (const item of sources) {
    signal.throwIfAborted()
    const part=(await read(item,signal)).slice(44)
    pcm.push(part)
    const samples=new Int16Array(await part.arrayBuffer())
    for (let i=0;i<samples.length;i+=320) bins.push(frameLevel(samples.subarray(i,i+320)))
  }
  return {blob:wav(pcm),bins}
}

function drawWave(canvas,bins,left,span,gates,low,high) {
  const ctx=canvas.getContext('2d')
  const {width,height}=canvas
  const y=db=>(high-db)*height/(high-low)
  ctx.clearRect(0,0,width,height)
  ctx.fillStyle='#164b4130'
  for (let db=low;db<=high;db+=5) ctx.fillRect(0,y(db),width,1)
  ctx.fillStyle='#185a4c'
  for (let i=0;i<width;i++) {
    const from=Math.floor((left+i*span/width)*50)
    const to=Math.min(bins.length,Math.ceil((left+(i+1)*span/width)*50))
    let peak=low
    for (let j=from;j<to;j++) peak=Math.max(peak,bins[j])
    ctx.fillRect(i,y(peak),1,height-y(peak))
  }
  ctx.beginPath()
  for (const [i,g] of gates.entries()) {
    const end=gates[i+1]?.time ?? left+span
    if (end<left || g.time>left+span) continue
    ctx.lineTo(Math.max(0,(g.time-left)*width/span),y(g.db))
    ctx.lineTo(Math.min(width,(end-left)*width/span),y(g.db))
  }
  ctx.strokeStyle='#ff9b22'
  ctx.lineWidth=4
  ctx.setLineDash([8,6])
  ctx.stroke()
}

// Keep original offsets so words after a rejected gap still seek correctly.
export async function gatedSegments(audio,threshold,signal) {
  const parts=[]
  let start,offset=0
  const gate=liveGate(frame=>{
    if (frame==='start') start=offset-gate.pre.length*640
    if (frame==='end') {
      const end=Math.min(offset+640,audio.size-44)
      parts.push({audio:wav([audio.slice(44+start,44+end)]),offset:start/32000})
    }
  })
  while (offset<audio.size-44) {
    signal.throwIfAborted()
    const samples=new Int16Array(await audio.slice(44+offset,44+offset+640*500).arrayBuffer())
    for (let i=0;i<samples.length;i+=320,offset+=640) gate.push(samples.subarray(i,i+320),threshold)
  }
  gate.finish()
  return parts
}

// The local file endpoint accepts at most 2 MB of PCM. Prefer a quiet
// boundary in the last five seconds, without dropping or repeating samples.
async function transcribeTrack(blob,signal,progress) {
  const end=blob.size-44
  for (let start=0;start<end;) {
    signal.throwIfAborted()
    let stop=Math.min(end,start+60*32000)
    if (stop<end) {
      const from=stop-5*32000
      const tail=new Int16Array(await blob.slice(44+from,44+stop).arrayBuffer())
      let best=Infinity
      for (let i=0;i<tail.length;i+=1600) {
        let energy=0
        for (let j=i;j<i+1600;j++) energy+=tail[j]**2
        if (energy<=best) { best=energy; stop=from+(i+800)*2 }
      }
    }
    const audio=wav([blob.slice(44+start,44+stop)])
    const result=await postAudio('transcribe',audio,{'X-Word-Times':'1'},signal)
    progress(result.text,stop/end,result.ranges,start/32000)
    start=stop
  }
}

function timedWords(text,ranges,offset,approx=false) {
  const tokens=text?.match(/\S+/g) || []
  if (ranges?.length!==tokens.length) return []
  return tokens.flatMap((word,i)=>{
    const [a,b]=ranges[i]
    return b>a ? [{word,start:offset+a/1000,end:offset+b/1000,approx}] : []
  })
}

function clipWords(entry,trace) {
  const text=entry.item.info.transcript
  const exact=timedWords(text,trace?.ranges,entry.start)
  if (exact.length) return exact
  // Older traces have cumulative text and audio spans, not per-word timestamps.
  // Interpolate only across the new words in each committed speech span.
  const tokens=text.match(/\S+/g)||[]
  const ranges=[]
  function add(count,start,end) {
    const n=count-ranges.length
    if (!(end>start && n>0)) return
    for (let j=0;j<n;j++) ranges.push([start+(end-start)*j/n,start+(end-start)*(j+1)/n])
  }
  for (const r of trace?.revisions||[]) {
    if (r.final && text.startsWith(r.text)) add(r.text.match(/\S+/g)?.length,r.startMs,r.endMs)
  }
  add(tokens.length,ranges.at(-1)?.[1]||0,entry.item.info.durationMs)
  return timedWords(text,ranges,entry.start,true)
}

// Subtract the width of earlier words, then pool adjacent collisions.
// Each cluster shares its displacement so one fast phrase stays readable.
export function wordPositions(words,width) {
  const blocks=[], offsets=[]
  let total=0
  for (const {x,size} of words) {
    offsets.push(total)
    blocks.push({sum:x-total,count:1})
    total+=size+4
    while (blocks.length>1) {
      const a=blocks.at(-2), b=blocks.at(-1)
      if (a.sum/a.count<=b.sum/b.count) break
      a.sum+=b.sum
      a.count+=b.count
      blocks.pop()
    }
  }
  const slack=Math.max(0,width-total+4)
  let i=0
  return blocks.flatMap(({sum,count})=>{
    const shift=Math.min(slack,Math.max(0,sum/count))
    return Array.from({length:count},()=>offsets[i++]+shift)
  })
}

// Keep the time beneath the trackpad gesture fixed when scaling.
export function waveformWindow(left,span,length,fraction,factor,pan=0) {
  const width=Math.min(length,Math.max(1,span*factor))
  const start=left+fraction*(span-width)+pan*span
  return {left:Math.max(0,Math.min(start,length-width)),span:width}
}

export function speakerReview(items,{read,openClip,pauseOthers,apple}) {
  const root=element('section','','speakerReview')
  const speakers=new Map()
  for (const item of items) {
    const key=item.info.speakerId || item.info.speaker || 'Unknown'
    if (!speakers.has(key)) speakers.set(key,[])
    speakers.get(key).push(item)
  }
  const tabs=element('div','','speakers')
  const panel=element('div','','speakerPanel')
  root.append(tabs,panel)
  let redraw
  root.update=(id,data)=>{
    const item=items.find(i=>i.id===id)
    if (!item) return
    Object.assign(item.info,data)
    redraw()
  }
  function show(list,button) {
    root.cleanup?.()
    panel.replaceChildren()
    for (const tab of tabs.children) tab.setAttribute('aria-pressed',tab===button)
    const {sources,intervals,length,full,gates}=timelineFor(list)
    const controller=new AbortController()
    const player=element('audio')
    player.controls=true
    player.onplay=()=>pauseOthers(player)
    let url,recording
    const opened=new Set()
    root.cleanup=()=>{
      controller.abort()
      player.pause()
      if (url) URL.revokeObjectURL(url)
      for (const row of opened) row.cleanup()
    }
    const top=element('div','','row')
    top.append(heading('h3','Waveform'),element('span',full?'Full mic audio':'Clips only · gaps unavailable'))
    const tools=element('div','','waveTools')
    const control=(text,label,action)=>{
      const button=element('button',text)
      button.title=label
      button.setAttribute('aria-label',label)
      button.onclick=action
      tools.append(button)
      return button
    }
    const back=control('←','Pan earlier',()=>view(left-span/2))
    const forward=control('→','Pan later',()=>view(left+span/2))
    const out=control('−','Zoom out',()=>zoom(2))
    const fit=control('Fit','Show entire recording',()=>view(0,length))
    const closer=control('+','Zoom in',()=>zoom(0.5))
    const scale=element('select')
    scale.setAttribute('aria-label','Waveform dBFS range')
    const scales=[[-70,0],[-60,-20],[-50,-30],[-70,-50],[-30,0]]
    scales.forEach(([low,high],i)=>scale.add(new Option(low+' to '+high+' dBFS',i)))
    scale.value=setting('historyScale',1,0,scales.length-1)
    scale.onchange=()=>{ remember('historyScale',scale.selectedIndex); view(left) }
    tools.append(scale)
    let visibleWords=setting('words',true)
    const toggle=control('Words','Show word labels',()=>{
      visibleWords=!visibleWords
      remember('words',visibleWords)
      toggle.setAttribute('aria-pressed',visibleWords)
      drawWords()
    })
    toggle.setAttribute('aria-pressed',visibleWords)
    top.classList.add('waveHeading')
    top.append(tools)
    const wave=element('div','','waveform')
    const strip=element('div','','wordStrip')
    strip.hidden=true
    const canvas=element('canvas')
    canvas.width=1600
    canvas.height=180
    const axis=element('div','','dbAxis')
    wave.append(axis)
    const cursor=element('i','','cursor')
    const seek=element('input')
    seek.type='range'
    seek.min=seek.value='0'
    seek.max=length
    seek.step='0.01'
    seek.disabled=true
    seek.setAttribute('aria-label','Seek speaker audio')
    const legend=element('div','','row waveLegend')
    const status=element('span','Loading audio…')
    const caption=element('span')
    const levelLabel=element('span','','levelLabel')
    legend.append(caption,levelLabel,status)
    const clips=element('div','','intervals')
    const filters=element('div','','speakers')
    const backgroundCount=intervals.filter(e=>e.item.info.kind==='background').length
    const normal=element('button','Clips · '+(intervals.length-backgroundCount))
    const background=element('button','Background · '+backgroundCount)
    const empty=element('p')
    filters.append(normal,background,heading('h3','Clips').lastChild)
    panel.append(top,strip,wave,legend,player,filters,empty,clips)
    const pan=element('input','','wavePan')
    pan.type='range'
    pan.min=0
    pan.step='any'
    pan.setAttribute('aria-label','Pan waveform')
    pan.oninput=()=>view(pan.valueAsNumber)
    wave.after(pan)
    let left=0,span=length,peaks
    let fresh
    const resize=new ResizeObserver(()=>drawWords())
    resize.observe(wave)
    controller.signal.addEventListener('abort',()=>resize.disconnect(),{once:true})
    const percent=time=>100*(time-left)/span+'%'
    const rail=element('div','','wordRail')
    const svgTag=name=>document.createElementNS('http://www.w3.org/2000/svg',name)
    const guides=svgTag('svg')
    guides.setAttribute('aria-hidden','true')
    const guide=element('div','','wordGuide')
    guide.hidden=true
    wave.append(guide)
    let labels=[], activeLabel,wordFrame
    function connectWords() {
      const scroll=rail.scrollLeft,width=wave.clientWidth
      guides.replaceChildren()
      for (const item of labels) {
        const x=item.left-scroll+1
        if (x<0 || x>width) continue
        const path=svgTag('path')
        path.setAttribute('d','M'+x+' 0 L'+item.x+' 22 v5')
        path.classList.toggle('active',item===activeLabel)
        if (item!==activeLabel) path.style.opacity=Math.max(.16,Math.min(1,65/Math.abs(x-item.x)))
        guides.append(path)
      }
    }
    rail.onscroll=connectWords
    function focusWord(item) {
      activeLabel=item
      guide.hidden=!item
      if (item) guide.style.left=item.x+'px'
      connectWords()
    }
    function alignWords(time) {
      if (!labels.length || rail.scrollWidth<=rail.clientWidth) return
      const at=labels.findLast(item=>item.word.start<=time) || labels[0]
      rail.scrollLeft=at.left-at.x
    }
    function scheduleWords() {
      if (wordFrame || controller.signal.aborted) return
      wordFrame=requestAnimationFrame(()=>{ wordFrame=null; drawWords() })
    }
    function drawWords() {
      if (controller.signal.aborted) return
      strip.replaceChildren()
      rail.replaceChildren()
      guide.hidden=true
      activeLabel=null
      labels=[]
      strip.hidden=true
      if (!visibleWords || !wave.clientWidth) return
      const visible=w=>w.end>left && w.start<left+span
      const words=[]
      for (const e of entries) {
        if (e.start===null || !visible(e) || !e.item.info.transcript) continue
        if (!e.words) {
          e.words=clipWords(e)
          if (e.item.info.revisions || e.item.info.fallback) {
            fetch('examples/'+e.item.id+'?trace',{signal:controller.signal})
              .then(r=>r.json()).then(trace=>{ e.words=clipWords(e,trace); scheduleWords() })
              .catch(()=>{}) // Keep approximate labels when no trace is available.
          }
        }
        for (const w of e.words) {
          if (visible(w) && (!fresh || w.end<=fresh.start || w.start>=fresh.end)) words.push(w)
        }
      }
      if (fresh) words.push(...fresh.words.filter(visible))
      strip.hidden=false
      if (!words.length) {
        strip.textContent='No words in this range'
        return
      }
      strip.append(rail,guides)
      const width=wave.clientWidth
      for (const w of words.sort((a,b)=>a.start-b.start)) {
        const x=Math.max(0,(w.start-left)/span*width)
        const label=element('button',(w.approx?'≈':'')+w.word)
        label.title=(w.approx?'Estimated · ':'')+rangeText(w)
        const item={word:w,label,x}
        label.onpointerenter=label.onfocus=()=>focusWord(item)
        label.onpointerleave=label.onblur=()=>focusWord(null)
        label.onclick=()=>{
          if (seek.disabled) return
          player.currentTime=w.start
          if (full && apple) setRange(w.start,w.end)
        }
        rail.append(label)
        labels.push(item)
      }
      for (const item of labels) item.size=item.label.offsetWidth
      const positions=wordPositions(labels,width)
      labels.forEach((item,i)=>{
        item.left=positions[i]
        item.label.style.left=item.left+'px'
      })
      const t=player.currentTime
      alignWords(t>=left && t<left+span && (!player.paused || left===0 || selection) ? t : left+span/2)
      connectWords()
    }
    function view(start,width=span) {
      span=Math.min(length,Math.max(1,width))
      left=Math.max(0,Math.min(length-span,start))
      pan.hidden=fit.disabled=out.disabled=span>=length
      closer.disabled=span<=1
      back.disabled=left<=0
      forward.disabled=left>=length-span
      pan.max=length-span
      pan.value=left
      pan.setAttribute('aria-valuetext',stamp(left)+' to '+stamp(left+span))
      seek.min=left
      seek.max=left+span
      const [low,high]=scales[scale.selectedIndex]
      axis.replaceChildren(...[high,(high+low)/2,low].map(n=>element('span',n)))
      if (peaks) drawWave(canvas,peaks,left,span,gates,...scales[scale.selectedIndex])
      drawWords()
      for (const e of entries) if (e.band) {
        e.band.style.left=percent(e.start)
        e.band.style.width=100*(e.end-e.start)/span+'%'
      }
      if (selection) showSelection()
      tooltip.hidden=true
      highlight(null)
      position()
      if (pointerX!=null) inspect(pointerX)
    }
    function zoom(factor) {
      const center=selection?(selection.start+selection.end)/2:player.currentTime
      const focus=center>=left && center<=left+span?center:left+span/2
      const width=Math.min(length,Math.max(1,span*factor))
      view(focus-width/2,width)
    }
    function reveal(t) {
      if (t<left || t>=left+span) view(t-span/3)
    }
    const playRange=rangePlayer(player)
    let entries=[]
    function select(entry) {
      if (!entry.detail.firstElementChild) {
        const row=openClip(entry.item,(from,to)=>{
          if (entry.start===null || seek.disabled) throw Error('Audio unavailable')
          reveal(entry.start+from)
          return playRange(entry.start+from,Math.min(entry.end,entry.start+to))
        })
        opened.add(row)
        entry.detail.append(row)
        entry.button.setAttribute('aria-expanded','true')
      }
    }
    for (const entry of intervals) {
      const {item,start,end}=entry
      if (start!==null) {
        const band=entry.band=element('i','','band')
        band.style.left=100*start/length+'%'
        band.style.width=100*(end-start)/length+'%'
        wave.append(band)
      }
      const button=entry.button=element('button','','interval')
      button.setAttribute('aria-expanded','false')
      const time=start===null?'—':clock(start)+'.'+Math.floor((start%1)*10+0.00001)
      button.append(element('time',time),element('span',textFor(item)),element('small',sec(item.info.durationMs)))
      const detail=entry.detail=element('div')
      button.onclick=()=>{
        if (detail.firstChild) {
          const row=detail.firstChild
          row.cleanup()
          opened.delete(row)
          row.remove()
          button.setAttribute('aria-expanded','false')
        } else {
          if (start!==null && !seek.disabled) { reveal(start); player.currentTime=start }
          select(entry)
        }
      }
      clips.append(button,detail)
    }
    redraw=()=>{
      for (const e of intervals) {
        e.button.querySelector('span').textContent=textFor(e.item)
        if (e.words && e.text!==e.item.info.transcript) e.words=null
        e.text=e.item.info.transcript
      }
      drawWords()
    }
    function switchClips(ungated) {
      normal.setAttribute('aria-pressed',!ungated)
      background.setAttribute('aria-pressed',ungated)
      entries=intervals.filter(e=>{
        const active=(e.item.info.kind==='background')===ungated
        e.button.hidden=e.detail.hidden=!active
        if (e.band) e.band.hidden=!active
        return active
      })
      caption.textContent=(ungated?'Background':'Clips')+' · '+entries.length
      empty.hidden=!!entries.length
      empty.textContent=ungated?'No ungated passes saved. Try transcribing full audio.':'No audio passed the threshold.'
      fresh=null
      view(left)
    }
    normal.onclick=()=>switchClips(false)
    background.onclick=()=>switchClips(true)
    wave.append(canvas,cursor,seek)
    const tooltip=element('div','','waveTip')
    tooltip.hidden=true
    wave.append(tooltip)
    const gateLabel=element('span','','gateLabel')
    if (gates.length) legend.insertBefore(gateLabel,status)
    const gateAt=t=>gates.findLast(g=>g.time<=t)
    const gateText=g=>g?(g.estimated?'≈ ':'')+g.db+' dBFS':''
    let hovered
    function highlight(entry) {
      for (const e of [hovered,entry]) {
        if (!e) continue
        for (const node of [e.band,e.button]) node?.classList.toggle('hovered',e===entry)
      }
      hovered=entry
    }
    const clipAt=t=>entries.find(e=>e.start!==null && t>=e.start && t<e.end)
    let drag,selection
    const range=element('div','','waveRange')
    range.hidden=true
    wave.append(range)
    let pointerX=null
    const probe=element('i','','levelProbe')
    probe.hidden=true
    wave.append(probe)
    const fractionAt=(x,box)=>Math.max(0,Math.min(1,(x-box.left)/box.width))
    const timeAt=event=>left+fractionAt(event.clientX,wave.getBoundingClientRect())*span
    function readout(t) {
      const db=peaks?.[Math.min(peaks.length-1,Math.floor(t*50))]
      levelLabel.textContent=stamp(t)+' · RMS '+formatLevel(db)+' dBFS'
      gateLabel.textContent='Gate '+(gateText(gateAt(t))||'unknown')
      return db
    }
    function inspect(clientX) {
      const box=wave.getBoundingClientRect()
      const fraction=fractionAt(clientX,box)
      const x=fraction*box.width
      const t=left+fraction*span
      const db=readout(t)
      probe.hidden=false
      probe.style.left=x+'px'
      const entry=clipAt(t)
      highlight(entry)
      const note=entry?'Clip '+(entries.indexOf(entry)+1)+' · '+textFor(entry.item):'Outside clips'
      const gate=gateAt(t)
      tooltip.textContent=[stamp(t),db!=null && formatLevel(db)+' dBFS RMS',gate && 'Gate '+gateText(gate),note].filter(Boolean).join(' · ')
      tooltip.hidden=false
      tooltip.style.left=Math.max(0,Math.min(box.width-tooltip.offsetWidth,x-tooltip.offsetWidth/2))+'px'
    }
    function clearProbe() {
      pointerX=null
      probe.hidden=tooltip.hidden=true
      highlight(null)
      readout(player.currentTime)
    }
    wave.onpointermove=event=>{
      if (drag) {
        if (drag.id===event.pointerId && Math.abs(event.clientX-drag.x)>=4) {
          drag.moved=true
          const end=timeAt(event)
          setRange(drag.start,end)
          readout(end)
        }
        return
      }
      if (event.pointerType==='touch') return
      pointerX=event.clientX
      inspect(pointerX)
    }
    wave.onpointerleave=clearProbe

    // Chrome reports trackpad pinches as Ctrl+wheel. Safari also exposes
    // cumulative gesture scales. Leave ordinary vertical scrolling alone.
    let gestureScale=null
    function navigate(clientX,factor,deltaX=0) {
      const box=wave.getBoundingClientRect()
      pointerX=Number.isFinite(clientX)?clientX:box.left+box.width/2
      const next=waveformWindow(left,span,length,fractionAt(pointerX,box),factor,deltaX/box.width)
      if (next.left!==left || next.span!==span) view(next.left,next.span)
    }
    wave.addEventListener('wheel',event=>{
      const pinch=event.ctrlKey
      const dx=event.shiftKey && !event.deltaX ? event.deltaY : event.deltaX
      if (!pinch && (!dx || (!event.shiftKey && Math.abs(dx)<Math.abs(event.deltaY)))) return
      event.preventDefault()
      if (drag || gestureScale!==null) return
      const unit=event.deltaMode===1?16:event.deltaMode===2?wave.clientWidth:1
      if (pinch) navigate(event.clientX,Math.exp(event.deltaY*unit*.01))
      else navigate(event.clientX,1,dx*unit)
    },{passive:false})
    wave.addEventListener('gesturestart',event=>{
      event.preventDefault()
      gestureScale=1
    },{passive:false})
    wave.addEventListener('gesturechange',event=>{
      event.preventDefault()
      if (gestureScale!==null && event.scale>0 && !drag) navigate(event.clientX,gestureScale/event.scale)
      gestureScale=event.scale
    },{passive:false})
    wave.addEventListener('gestureend',event=>{
      event.preventDefault()
      gestureScale=null
    },{passive:false})
    const compare=element('button','Transcribe full audio','compareTrack')
    const clear=element('button','Clear selection','clearRange')
    const description=element('span','Drag to select audio','rangeLabel')
    const stamp=t=>clock(t)+'.'+String(Math.floor(t*100)%100).padStart(2,'0')
    const rangeText=part=>stamp(part.start)+' – '+stamp(part.end)
    let busy=false
    const trial=element('select')
    trial.setAttribute('aria-label','Selection gate')
    trial.add(new Option('Gate off','off'))
    for (let db=-70;db<=0;db++) trial.add(new Option('Gate '+db+' dBFS',db))
    trial.value=setting('trialGate','off')
    if (trial.selectedIndex<0) trial.value='off'
    trial.onchange=()=>remember('trialGate',trial.value)
    trial.hidden=true
    function showSelection() {
      range.style.left=percent(selection.start)
      range.style.width=100*(selection.end-selection.start)/span+'%'
    }
    function setRange(a,b) {
      selection=a===b?null:{start:Math.min(a,b),end:Math.max(a,b)}
      range.hidden=trial.hidden=clear.hidden=!selection
      if (selection) showSelection()
      description.textContent=selection?rangeText(selection):'Drag to select audio'
      if (!busy) compare.textContent=selection?'Transcribe selection':'Transcribe full audio'
    }
    if (full && apple) {
      clear.hidden=true
      clear.onclick=()=>setRange()
      wave.classList.add('selectable')
      wave.onpointerdown=event=>{
        if (!event.isPrimary || event.button!==0 || seek.disabled) return
        event.preventDefault()
        seek.focus({preventScroll:true})
        wave.setPointerCapture(event.pointerId)
        drag={id:event.pointerId,x:event.clientX,start:timeAt(event)}
        clearProbe()
      }
      wave.onpointerup=event=>{
        if (drag?.id!==event.pointerId) return
        const {moved,start}=drag
        drag=null
        const end=timeAt(event)
        if (moved) {
          setRange(start,end)
          player.pause()
          player.currentTime=Math.min(start,end)
        } else {
          setRange()
          player.currentTime=end
          const entry=clipAt(end)
          if (entry) select(entry)
        }
        position()
      }
      wave.onlostpointercapture=()=>{ drag=null }
      seek.onkeydown=event=>{ if(event.key==='Escape') setRange() }
      const comparison=element('div','','comparison')
      const result=element('p')
      const title=heading('h4','Audio transcript')
      const controls=element('div','','rangeControls')
      title.hidden=compare.disabled=true
      controls.append(description,trial,compare,clear)
      comparison.append(controls,title,result)
      player.after(comparison)
      compare.onclick=async()=>{
        busy=compare.disabled=true
        const part=selection
        const words=[]
        const audio=part ? wav([recording.slice(44+2*Math.floor(part.start*16000),44+2*Math.ceil(part.end*16000))]) : recording
        const threshold=part && trial.value!=='off'?Number(trial.value):null
        title.firstChild.nodeValue=part?'Selection · '+rangeText(part)+' · '+trial.selectedOptions[0].text+' ':'Full audio transcript '
        title.hidden=false
        result.textContent=''
        compare.textContent='Transcribing…'
        try {
          const segments=threshold===null?[{audio,offset:0}]:await gatedSegments(audio,threshold,controller.signal)
          for (const [i,segment] of segments.entries()) {
            await transcribeTrack(segment.audio,controller.signal,(text,fraction,ranges,offset)=>{
              words.push(...timedWords(text,ranges,(part?.start||0)+segment.offset+offset))
              result.textContent=[result.textContent,text].filter(Boolean).join(' ')
              compare.textContent='Transcribing · '+Math.round((i+fraction)/segments.length*100)+'%'
            })
          }
          result.textContent||=segments.length?'No speech detected.':'No audio passed this gate.'
          fresh=words.length?{start:part?.start||0,end:part?.end||length,words}:null
          drawWords()
        } catch {
          result.append(' Could not finish transcription. Try again.')
        } finally {
          busy=compare.disabled=false
          compare.textContent=selection?'Transcribe selection':'Transcribe full audio'
        }
      }
    }
    function position() {
      const t=player.currentTime
      cursor.style.left=percent(t)
      seek.value=t
      status.textContent=span<length?stamp(left)+' – '+stamp(left+span):clock(t)+' / '+clock(length)
      if (pointerX==null && !drag) readout(t)
      for (const e of entries) {
        const playing=e.start!==null && t>=e.start && t<e.end
        e.button.classList.toggle('current',playing)
      }
    }
    seek.oninput=()=>{ player.currentTime=Number(seek.value); position() }
    seek.onchange=()=>{
      const entry=clipAt(player.currentTime)
      if (entry) select(entry)
    }
    player.ontimeupdate=()=>{
      position()
      const t=player.currentTime
      if (t<left || t>left+span || rail.matches(':hover')) return
      const current=labels.findLast(item=>item.word.start<=t)
      if (current) {
        const x=current.left-rail.scrollLeft
        if (x<0 || x+current.size>rail.clientWidth) alignWords(t)
      }
    }
    switchClips(false)
    loadWave(sources,length,read,controller.signal).then(({blob,bins})=>{
      if (controller.signal.aborted) return
      peaks=bins
      if (pointerX!=null) inspect(pointerX)
      else readout(player.currentTime)
      drawWave(canvas,peaks,left,span,gates,...scales[scale.selectedIndex])
      recording=blob
      compare.disabled=false
      player.src=url=URL.createObjectURL(blob)
      player.onloadedmetadata=()=>{ seek.disabled=false; position() }
    }).catch(()=>{ status.textContent='Could not load audio. Refresh to retry.' })
  }
  const names=new Set()
  for (const list of speakers.values()) {
    const name=list[0].info.speaker || 'Unknown'
    const tab=element('button',names.has(name)?name+' · '+(tabs.childElementCount+1):name)
    names.add(name)
    tab.onclick=()=>show(list,tab)
    tabs.append(tab)
  }
  tabs.firstChild?.click()
  return root
}
