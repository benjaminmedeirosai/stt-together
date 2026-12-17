import {audioReplayButton,replayButton,stopReplay,setting,remember,groupClips,analysis,speakerReview,setupHelp,rangePlayer} from './history.js?v=e28bece717a0'
import {backgroundInsertions,LiveSpeech,postAudio,score,localClips} from './speech.js?v=6cf5050eff5e'
import {createRoom,validRoom} from './room.js?v=02e81b6e75a9'
import {liveGate, wav, PeakHistory, peakStyle, levelHeight, frameLevel,gateEstimates} from './gate.js?v=9d5716ad2c60'

const $ = id => document.getElementById(id)
setupHelp($('helpDialog'))
let host = false
const config = ['localhost','127.0.0.1'].includes(location.hostname)
  ? await fetch('config').then(r=>r.json()).catch(()=>({})) : {}
const apple = !!config.apple
function setMode(enabled) {
  $('mode').textContent=enabled?'Apple Speech · English':'Awaiting Mac'
  $('empty').querySelector('h2').textContent=enabled?'Waiting for speech':'Waiting for transcription'
  $('empty').querySelector('p').textContent=enabled
    ? 'Captions appear here when anyone in the room speaks.'
    : host ? 'Join this room from the Mac, then select it under Room & invite → Transcription device.'
    : 'The mic will be available when the host connects a transcription device.'
}
let conversation, page='live', selectedGroup, listVersion=0
const saving = new Set()
function saveTracked(...args) {
  const operation = archive(...args)
  saving.add(operation)
  operation.then(()=>saving.delete(operation),()=>saving.delete(operation))
  return operation
}
if (!isSecureContext) {
  $('micHelp').hidden = false
  if (!location.hash) $('notice').textContent = 'Open the full invite link from the Mac to join its room.'
}
async function patch(id,data) {
  if (!config.local) return localClips('reference',{id,...data})
  const res = await fetch('examples/'+id,{method:'PATCH',headers:{'X-Together':'audio'},body:JSON.stringify(data)})
  if (!res.ok) throw Error('Could not update recording')
}
function hex(value) {
  return Array.from(new TextEncoder().encode(value),x=>x.toString(16).padStart(2,'0')).join('')
}
async function archive(blob, speaker, reference, result, metadata) {
  const info = {...metadata,speaker,durationMs:(blob.size-44)/32}
  if (!config.local) {
    return localClips('save',{id:crypto.randomUUID(),time:info.startedAt/1000,blob,
      sentence:reference,info})
  }
  // Save the audio even when the analyzer fails.
  const item = await postAudio('examples',blob,{'X-Recording':hex(JSON.stringify(metadata)),'X-Speaker':hex(speaker),'X-Sentence':hex(reference)})
  if (result) {
    result.then(async data=>{
      await patch(item.id,data)
      if (page!=='live') updateResult(item.id,{...data,chunks:data.trace?.chunks?.length,
        revisions:data.trace?.revisions?.length,finishMs:data.trace?.finishMs})
    }).catch(()=>{ $('notice').textContent='Audio saved. Live transcript unavailable for this clip.' })
  }
  return item
}
function complete(turn) {
  if (!turn.frames.length) return
  save(turn)
  const blob = wav(turn.frames)
  const result = turn.live?.finish(blob)
  saveTracked(blob,turn.name,'',result,turn.metadata).catch(()=>{
    $('notice').textContent='Could not auto-save a clip. Download it from Clips before leaving.'
  })
  if (result) result.then(data=>turn.show(data.transcript || '[No speech detected]',false,data.ranges))
    .catch(()=>turn.show('[Apple Speech unavailable]',false))
}
const active = new Map(), rows = new Map()
const colors = ['#a6f2c3','#ffc59e','#9edcff','#e1bdff','#f4e090','#ffbcd7','#aff3ed','#d7d7ff']
let clips = 0, ready = false
let displayName = ''
try { displayName = localStorage.getItem('together.name')?.trim() || '' } catch {}
const disclosureVersion=1
const myName = ()=>displayName
function editProfile(field, firstVisit=false) {
  const isRoom=field==='room'
  const isConversation=field==='conversation'
  const dialog=$('editDialog')
  $('welcome').hidden=!firstVisit
  $('cancelEdit').hidden=firstVisit
  $('saveName').textContent=firstVisit?'I understand and continue':'Save'
  dialog.oncancel=firstVisit ? e=>e.preventDefault() : null
  $('editLabel').textContent=isConversation?'Conversation name for everyone':isRoom?'Room name':'Display name'
  $('name').autocomplete=field==='profile'?'nickname':'off'
  $('name').maxLength=isConversation?80:isRoom?60:30
  $('name').value=isConversation?conversation.name:isRoom?$('roomName').textContent:displayName
  $('editForm').onsubmit=e=>{
    e.preventDefault()
    const value=$('name').value.trim()
    if(isConversation) room.renameConversation(value)
    else if(isRoom) room.rename(value)
    else {
      displayName=value
      $('myName').textContent=value
      try { localStorage.setItem('together.name',value) } catch {}
      if (firstVisit) remember('recordingDisclosure',disclosureVersion)
      else room.identity(value,!!stream)
    }
    dialog.close()
  }
  dialog.showModal()
  $('name').select()
}
if (!displayName || setting('recordingDisclosure',0,0,disclosureVersion)!==disclosureVersion) {
  editProfile('profile',true)
  await new Promise(resolve=>$('editDialog').addEventListener('close',resolve,{once:true}))
}
$('myName').textContent = displayName
$('editRoom').hidden = !host
$('editRoom').onclick=()=>editProfile('room')
$('editName').onclick=()=>editProfile('profile')
$('editConversation').onclick=()=>editProfile('conversation')
$('cancelEdit').onclick=()=>$('editDialog').close()
function rosterChanged({roomName,members,owner,id,chosen}) {
  for (const source of tracks.keys()) {
    if (!members.some(m=>m.id===source)) finishTrack(source)
  }
  $('roomName').textContent=roomName
  host = owner===id
  $('editConversation').disabled=!host
  $('editConversation').title=host?'Rename conversation':'Only the host can rename the conversation'
  $('editRoom').hidden = $('newConversation').hidden = !host
  $('handoff').hidden = !host || members.length<2
  if (!host) $('providers').hidden = true
  const select = $('successor')
  const previous = select.value
  select.replaceChildren(...members.filter(m=>m.id!==owner).map(m=>new Option(m.name+' · '+m.id.slice(0,4),m.id)))
  if (members.some(m=>m.id===previous)) select.value = previous
  $('hint').textContent = host ? 'Manage hosting in Room & invite.' : apple && chosen===id
    ? 'This Mac is transcribing the room.' : apple
    ? 'This Mac can transcribe. Ask the host to select it under Room & invite.'
    : 'You can follow captions without enabling your microphone.'
  $('roomRosterLabel').textContent = $('peopleLabel').textContent =
    members.length ? 'In this room · '+members.length : 'Connecting…'
  $('people').replaceChildren(...members.map(m=>{
    const person=document.createElement('li')
    const dot=document.createElement('i')
    dot.style.background=colors[m.color]
    const label=document.createElement('span')
    label.textContent=(m.name||'Guest')+(m.id===id?' (you)':'')
    const role=document.createElement('small')
    role.textContent=[m.id===owner?'Host':'',m.id===chosen&&m.apple?'Apple Speech':''].filter(Boolean).join(' · ')
    if(role.textContent) label.append(role)
    const mic=document.createElement('small')
    mic.textContent=m.mic?'Mic on':'Mic off'
    mic.classList.toggle('listening',!!m.mic)
    person.append(dot,label,mic)
    return person
  }))
  $('roomRoster').replaceChildren(...Array.from($('people').children,li=>li.cloneNode(true)))
}
$('files').hidden = true
$('transfer').onclick = () => room.transfer($('successor').value)
function updateControls() {
  $('mic').disabled = !ready || !window.isSecureContext
}
updateControls()
for (const height of [7,16,28,14,36,52,26,66,42,24,53,76,48,30,57,22,37,14,25,12,7]) {
  const bar = document.createElement('i')
  bar.style.height = height+'px'
  $('wave').append(bar)
}
$('invite').onclick = () => $('roomDialog').showModal()
$('closeRoom').onclick = () => $('roomDialog').close()
$('siteSettings').hidden = !config.local
$('site').value = setting('site',config.public_url || '')
function showInvite(room) {
  const url = new URL(location.href)
  let target = url
  if (config.local) {
    try {
      const site = new URL($('site').value)
      if (site.protocol === 'https:') target = site
    } catch {}
    $('siteHint').textContent = target === url ? 'Local testing only. Enter an HTTPS URL for phones.' : 'Phones open this HTTPS site. Apple Speech stays on this Mac.'
  }
  $('roomCode').value = room
  $('roomCode').hidden = $('codeLabel').hidden = room.length!==5
  target.hash = room
  $('link').value = target.href
  $('qr').replaceChildren()
  if (target.href.length > 500) return
  const code = qrcode(0,'M')
  code.addData(target.href)
  code.make()
  $('qr').innerHTML = code.createSvgTag({scalable:true})
}
$('copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText($('link').value)
    $('copy').textContent = 'Copied!'
    setTimeout(() => $('copy').textContent = 'Copy invite link', 1800)
  } catch { $('link').select() }
}
function switchRoom(token) {
  if (saving.size) {
    alert('Wait for saves before switching rooms.')
    return
  }
  if ((clips || stream || participants>1) && !confirm('Leave this room and discard any unsaved clips?')) return
  history.replaceState(null,'',location.pathname+location.search+(token ? '#'+token : ''))
  location.reload()
}
$('createRoom').onclick = () => switchRoom('')
$('joinForm').onsubmit = event => {
  event.preventDefault()
  const token = $('joinLink').value.trim().split('#').pop()
  if (!validRoom(token)) {
    $('joinHint').textContent = 'Use a 5-character room code (case-sensitive) or full invite link.'
    return
  }
  switchRoom(token)
}
const feed = $('feed')
const atBottom = () => feed.scrollHeight - feed.scrollTop - feed.clientHeight < 30
feed.onscroll = () => $('latest').hidden = atBottom()
$('latest').onclick = () => feed.scrollTop = feed.scrollHeight
function resize(delta) {
  const follow = atBottom()
  $('screen').style.setProperty('--size', Math.max(22, Math.min(104, parseFloat(getComputedStyle(feed).fontSize)+delta))+'px')
  remember('font',parseFloat($('screen').style.getPropertyValue('--size')))
  if (follow) $('latest').click()
}
const font=setting('font',0,0,104)
if (font>=22) $('screen').style.setProperty('--size',font+'px')
$('larger').onclick = () => resize(6)
$('smaller').onclick = () => resize(-6)
const screenBox = $('screen')
function expand(on) {
  screenBox.classList.toggle('big', on)
  const label = on ? 'Exit full screen' : 'Full screen'
  $('expand').setAttribute('aria-label',label)
  $('expand').querySelector('span').textContent = label
  $('latest').click()
}
$('expand').onclick = async () => {
  if (document.fullscreenElement) return document.exitFullscreen()
  if (screenBox.classList.contains('big')) return expand(false)
  expand(true)
  try { await screenBox.requestFullscreen() } catch { /* CSS fallback */ }
}
document.onfullscreenchange = () => expand(!!document.fullscreenElement)
document.onkeydown = e => { if (e.key === 'Escape') expand(false) }

const audioLinks=new Map()
function attachAudio(id) {
  const row=rows.get(id), url=audioLinks.get(id)
  if (!row || !url || row.sound) return
  row.sound=audioReplayButton(row.replay,url)
  row.firstChild.append(row.sound)
}
function render(msg) {
  if (msg.conversation && msg.conversation!==conversation?.id) return
  const follow = atBottom()
  $('empty').hidden = true
  let row = rows.get(msg.id)
  if (!row) {
    row = document.createElement('article')
    const label = document.createElement('b')
    label.style.color = colors[msg.color]
    label.textContent = msg.name
    const text=document.createElement('span')
    row.started=performance.now()
    row.revisions=[]
    row.replay=replayButton(row.revisions,text,()=>paintCaption(row))
    label.append(row.replay)
    row.append(label,text)
    feed.append(row)
    rows.set(msg.id,row)
    attachAudio(msg.id)
    if (rows.size > 100) {
      const oldest=rows.values().next().value
      if (oldest.querySelector('button[aria-pressed=true]')) stopReplay()
      oldest.remove()
      rows.delete(rows.keys().next().value)
    }
  }
  if (row.replay.getAttribute('aria-pressed')==='true') stopReplay()
  if (row.revisions.at(-1)?.text!==msg.text) {
    row.revisions.push({atMs:performance.now()-row.started,text:msg.text})
  }
  row.replay.hidden=!!msg.partial || row.revisions.length<2
  row.classList.toggle('partial',!!msg.partial)
  row.caption=msg.text
  paintCaption(row)
  if (gatedText.has(msg.id) && !row.aligned) { row.aligned=true; mergeBackground() }
  if (follow) feed.scrollTop = feed.scrollHeight
  $('latest').hidden = atBottom()
}
function publish(msg) { room.publish(msg) }
function save(turn) {
  if (!turn.frames.length) return
  const link = document.createElement('a')
  link.href = URL.createObjectURL(wav(turn.frames))
  audioLinks.set(turn.id,link.href)
  attachAudio(turn.id)
  link.download = 'clip-'+(++clips)+'-'+turn.name.replace(/[^a-z0-9_-]/gi,'_')+'.wav'
  link.textContent = '↓ '+turn.name+' · '+(turn.frames.length/50).toFixed(2)+' s · WAV'
  if (clips === 1) $('downloads').replaceChildren()
  $('downloads').prepend(link)
  $('clear').disabled = false
  $('clips').textContent = 'Clips ('+clips+')'
}
$('clear').onclick = () => {
  stopReplay()
  audioLinks.clear()
  for (const row of rows.values()) { row.sound?.remove(); row.sound=null }
  for (const a of $('downloads').children) URL.revokeObjectURL(a.href)
  $('downloads').textContent = 'Recorded WAV files will appear here.'
  $('clips').textContent = 'Clips (0)'
  clips = 0
  $('clear').disabled = true
}
// Store bounded WAV parts. Clip offsets count received frames, including pre-roll.
const tracks = new Map(), speakerIds = new Map()
function flushTrack(track) {
  if (!track.frames.length) return
  const offset = track.length-track.frames.length
  const blob = wav(track.frames)
  track.frames = []
  saveTracked(blob,track.name,'',null,{...track.info,kind:'track',offset,gateChanges:track.changes.splice(0),
    startedAt:track.info.startedAt+offset*20}).catch(()=>{
    $('notice').textContent='Could not save part of the full microphone recording.'
  })
}
function finishTrack(id) {
  const track=tracks.get(id)
  if (!track) return
  track.gate.finish()
  finishBackground(track)
  flushTrack(track)
  tracks.delete(id)
}
function finishBackground(track) {
  const pass=track.pass
  if (!pass) return
  track.pass=null
  const blob=wav(pass.frames)
  const result=pass.live.finish(blob)
  const offset=pass.offset
  saveTracked(blob,track.name,'',result,{...track.info,kind:'background',offset,
    startedAt:track.info.startedAt+offset*20}).catch(()=>{
    $('notice').textContent='Could not save background clip.'
  })
  result.then(result=>pass.show(result.transcript,result.ranges))
    .catch(()=>pass.show('',null,true))
}
function compareFrame(track,frame,level,token,reply) {
  if (track.token!==token) {
    finishBackground(track)
    track.token=token
  }
  const history=track.levels
  if (!token) { history.length=0; return }
  if (!track.pass) {
    const key=crypto.randomUUID()
    const levels=history.slice()
    const shift=levels.length*20, offset=track.length*20
    const show=(text,ranges,failed=false)=>{
      const timed=ranges?.map(([start,end])=>[start+shift,end+shift])
      reply({token,key,text,failed,offset,ranges,estimates:gateEstimates(levels,timed)})
    }
    track.pass={show,offset:track.length,frames:[],levels,live:new LiveSpeech(show,true)}
    show('')
  }
  history.push(level)
  if (history.length>125) history.shift()
  track.pass.levels.push(level)
  track.pass.frames.push(frame)
  track.pass.live.push(frame)
  if (track.pass.frames.length>=1000) finishBackground(track)
}
function receive(id, data, color, name, reply, speakerId) {
  if (data==='mute') {
    finishTrack(id)
    return receiveClip(id,'end',color)
  }
  if (![642,644].includes(data?.byteLength) || !(data instanceof ArrayBuffer || data instanceof Int16Array)) return receiveClip(id,data,color)
  const packet = data instanceof Int16Array ? data : new Int16Array(data)
  const frame = packet.subarray(-320)
  let track=tracks.get(id)
  if (!track) {
    if (!speakerId && !speakerIds.has(id)) speakerIds.set(id,crypto.randomUUID())
    track={name,frames:[],levels:[],changes:[],length:0,info:{speakerId:speakerId || speakerIds.get(id),trackId:crypto.randomUUID(),
      startedAt:Date.now(),conversation:{...conversation,roomName:$('roomName').textContent}}}
    track.gate=liveGate(part=>{
      if (part==='start') {
        // Opening the gate also includes the previous half-second of audio.
        for (const level of track.levels.slice(-track.gate.pre.length)) level.covered=true
        const offset=track.length-track.gate.pre.length
        receiveClip(id,'start:'+track.name,color,{...track.info,offset,
          startedAt:track.info.startedAt+offset*20,threshold:track.threshold})
      } else receiveClip(id,part,color)
    })
    tracks.set(id,track)
  }
  track.name=name
  track.threshold=Math.max(-70,Math.min(0,packet[0]))
  if (track.changes.at(-1)?.[1]!==track.threshold) track.changes.push([track.frames.length,track.threshold])
  const wasOpen=track.gate.active
  const db=track.gate.push(frame,track.threshold)
  if (apple) compareFrame(track,frame,{db,threshold:track.threshold,covered:wasOpen||track.gate.active},
    packet.length===322?packet[1]:0,reply)
  const turn=active.get(id)
  const token=track.token
  if (turn && turn.token!==token) {
    turn.token=token
    turn.compare=token ? (text,ranges)=>reply({token,key:turn.id,text,ranges,
      offset:turn.metadata.offset*20,gated:true}) : null
    turn.compare?.('')
  }
  track.frames.push(frame)
  track.length++
  if (track.frames.length===500) flushTrack(track)
}
function receiveClip(id, data, color, metadata) {
  const turn = active.get(id)
  if (typeof data === 'string' && data.startsWith('start:')) {
    const name = data.slice(6,36) || 'Guest'
    if (turn) complete(turn)
    const next = {id:crypto.randomUUID(),name,color,frames:[]}
    next.metadata = metadata || {startedAt:Date.now(),conversation:{...conversation,roomName:$('roomName').textContent}}
    next.show = (text,partial=true,ranges)=>{
      next.compare?.(text,ranges)
      publish({id:next.id,name,color,text,partial,conversation:next.metadata.conversation?.id})
    }
    next.live = new LiveSpeech((text,ranges)=>next.show(text,true,ranges),true)
    next.show('Listening…')
    active.set(id,next)
  } else if (turn) {
    if (data === 'end') {
      complete(turn)
      active.delete(id)
    } else if (data?.byteLength === 640 && turn.frames.length < 3000) {
      turn.frames.push(data)
      turn.live?.push(data)
    }
  }
}
function send(data) {
  if (data === 'start') data = 'start:'+myName()
  room.send(data)
}

const supported = navigator.mediaDevices?.getSupportedConstraints() || {}
const preferences = {noiseSuppression:false, autoGainControl:false, echoCancellation:false}

for (const key of Object.keys(preferences)) preferences[key]=setting(key,false)
function monitor(root) {
  root.append($('monitor').content.cloneNode(true))
  const output = root.querySelector('output')
  const bars = root.querySelector('.bars')
  const checks = root.querySelectorAll('input')
  let ceiling = 0, floor = -70
  let levels = new PeakHistory()
  for (const _ of levels.bars) bars.append(document.createElement('i'))
  function refresh(locked, settings) {
    for (const input of checks) {
      input.checked = preferences[input.name]
      input.disabled = locked || !supported[input.name]
      const value = settings?.[input.name]
      input.nextElementSibling.textContent = !supported[input.name] ? 'Unavailable'
        : !settings ? '' : value == null ? 'Unknown' : value ? 'On' : 'Off'
    }
  }
  for (const input of checks) input.onchange = () => {
    preferences[input.name] = input.checked
    remember(input.name,input.checked)
    roomMeter.refresh(false)
  }
  refresh(false)
  function draw() {
    levels.bars.forEach((peak,i) => {
      const bar = bars.children[i]
      const {height,color} = peakStyle(peak,ceiling,floor)
      bar.className = color
      bar.style.height = height+'%'
    })
    const peak = levels.recent
    output.className = peakStyle(peak).color
    const label = peak ? (20*Math.log10(peak)).toFixed(1)+' dBFS' : '— dBFS'
    output.textContent = peak >= 0.9999 ? 'Clip risk · '+label : label
  }
  return {
    refresh,
    setRange(low,high) { floor=low; ceiling=high; draw() },
    start() { levels = new PeakHistory(); draw(); refresh(true) },
    live(track) { refresh(true, track.getSettings()) },
    push(peak) { if (levels.push(peak)) draw() },
    stop() { levels.flush(); draw(); refresh(false) }
  }
}
const roomMeter = monitor($('roomInput'))
function openMic() {
  return navigator.mediaDevices.getUserMedia({audio:{channelCount:1,...preferences}})
}

let stream, context, node, gate, continuous=false
const graph=$('roomInput').querySelector('.graph')
const rmsLine=graph.querySelector('.rmsLine')
graph.insertAdjacentHTML('beforeend','<input type="range" id="threshold" aria-label="Noise gate" min="-70" max="0" value="-38">')
const levelsPanel=$('roomInput').querySelector('.levels')
levelsPanel.insertAdjacentHTML('beforeend','<div class="gateLegend"><span>RMS</span><label for="threshold">Gate <output id="db"></output></label></div>')
levelsPanel.querySelector('.row').insertAdjacentHTML('afterbegin',`
  <div class="meterZoom">
    <button id="zoomOut" aria-label="Zoom out on audio levels">−</button>
    <button id="zoomIn" aria-label="Zoom in on audio levels">+</button>
  </div>`)
const processing=$('roomInput').querySelector('.processing')
levelsPanel.append(processing)
processing.open=setting('processing',false)
processing.ontoggle=()=>remember('processing',processing.open)
processing.querySelector('summary').insertAdjacentHTML('beforeend',' <button class="help" id="micInfoButton" aria-label="About microphone recording and processing">?</button>')
$('micInfoButton').onclick=event=>{
  event.preventDefault()
  $('micInfo').showModal()
}
const gateSlider=$('threshold')
gateSlider.value=setting('gate',-38,-70,0)
let zoom=1, floor, ceiling, lastRms
gateSlider.oninput = () => {
  const db=gateSlider.valueAsNumber
  remember('gate',db)
  $('db').textContent=db+' dBFS'
  gateSlider.setAttribute('aria-valuetext',db+' dBFS')
  graph.style.setProperty('--gate',levelHeight(db,ceiling,floor)+'%')
}
function setZoom(next,restoredFloor) {
  zoom=next
  remember('zoom',zoom)
  const db=gateSlider.valueAsNumber
  const span=[70,40,20][zoom]
  // Keep the current gate in view, even when zooming near either limit.
  const preferred=zoom===2 ? Math.round(db/5)*5-10 : -60
  const lowest=Math.max(-70,db-span)
  const highest=Math.min(db,-span)
  floor=Math.max(lowest,Math.min(highest,restoredFloor ?? preferred))
  remember('meterFloor',floor)
  ceiling=floor+span
  gateSlider.min=floor
  gateSlider.max=ceiling
  $('zoomOut').disabled=zoom===0
  $('zoomIn').disabled=zoom===2
  roomMeter.setRange(floor,ceiling)
  gateSlider.oninput()
  if (!rmsLine.hidden) rmsLine.style.bottom=levelHeight(lastRms,ceiling,floor)+'%'
  for (const tick of graph.querySelectorAll('.meterTick')) tick.remove()
  for (let value=floor;value<=ceiling;value+=zoom===2?5:10) {
    const tick=document.createElement('div')
    tick.className='meterTick'
    tick.setAttribute('aria-hidden','true')
    tick.style.bottom=levelHeight(value,ceiling,floor)+'%'
    const label=document.createElement('span')
    label.textContent=value
    tick.append(label)
    graph.prepend(tick)
  }
}
$('zoomOut').onclick=()=>setZoom(zoom-1)
$('zoomIn').onclick=()=>setZoom(zoom+1)
const savedFloor=setting('meterFloor',0,-70,0)
setZoom(setting('zoom',1,0,2),savedFloor || undefined)
const background=$('showBackground')
const line=document.createElement('article')
function grayWord({word,info}) {
  const button=document.createElement('button')
  button.className='backgroundWord'
  button.textContent=word
  button.title='Inspect gate for '+word
  button.onclick=()=>inspectGate(word,info)
  return button
}
function paintCaption(row) {
  if (row.replay.getAttribute('aria-pressed')==='true') return
  const text=row.lastChild
  const extras=row.backgroundWords
  if (!extras?.length || !showBackground) {
    text.textContent=row.caption
    return
  }
  const words=/^(Listening…|\[No speech detected\])$/.test(row.caption)?[]:row.caption.match(/\S+/g)||[]
  const nodes=[]
  let j=0
  for (let i=0;i<=words.length;i++) {
    while (j<extras.length && (extras[j].index<=i || i===words.length)) nodes.push(grayWord(extras[j++]))
    if (i<words.length) nodes.push(words[i])
  }
  text.replaceChildren(...nodes.flatMap((node,i)=>i?[' ',node]:[node]))
}
function displayBackground() {
  const follow=atBottom()
  if (showBackground && !background.hidden && line.textContent) feed.append(line)
  else line.remove()
  $('empty').hidden=!!feed.childElementCount
  if (follow) feed.scrollTop=feed.scrollHeight
  $('latest').hidden=atBottom()
}
const ungatedText=new Map(), gatedText=new Map()
let comparisonToken=0
function resetComparison() {
  comparisonToken=comparisonToken%32767+1
  ungatedText.clear()
  gatedText.clear()
  $('gateAdvice').hidden=true
  line.replaceChildren()
  displayBackground()
}
let showBackground=setting('background',false)
background.setAttribute('aria-pressed',showBackground)
resetComparison()
background.onclick=()=>{
  showBackground=!showBackground
  background.setAttribute('aria-pressed',showBackground)
  remember('background',showBackground)
  $('gateAdvice').hidden=true
  for (const row of rows.values()) paintCaption(row)
  displayBackground()
}
$('closeAdvice').onclick=()=>$('gateAdvice').hidden=true
function inspectGate(word,s) {
  $('gateAdvice').hidden=false
  $('gateQuote').textContent='“'+word+'”'
  const apply=$('applyGate')
  apply.hidden=true
  let reason='Word timing unavailable for this passage.'
  if (s) {
    const gate=s.low===s.high?s.low:s.low+' to '+s.high
    reason='Gate '+gate+' dBFS · Highest 20 ms RMS '+s.peak+' dBFS. '
    if (s.covered===s.b-s.a) reason+='Already in a clip. The live wording may differ or still be updating.'
    else {
      reason+=s.covered?'Partly outside the gate. ':'Outside the gate. '
      if (s.suggest==null) reason+='No reliable setting found.'
      else {
        reason+='Estimated gate for this audio: '+s.suggest+' dBFS or lower. This can admit other sounds too.'
        apply.hidden=false
        apply.textContent='Set gate to '+s.suggest+' dBFS'
        apply.onclick=()=>{
          if (s.suggest<floor || s.suggest>ceiling) setZoom(0)
          gateSlider.value=s.suggest
          gateSlider.oninput()
          $('gateAdvice').hidden=true
        }
      }
    }
  }
  $('gateReason').textContent=reason
}
function comparison({token,key,text,gated,failed,estimates,ranges,offset=0}) {
  if (token!==comparisonToken || typeof text!=='string') return
  const parts=gated?gatedText:ungatedText
  const previous=parts.get(key)?.previous
  parts.set(key,{key,text,estimates,ranges,offset,previous})
  if (parts.size>(gated?20:4)) parts.delete(parts.keys().next().value)
  if (failed) $('notice').textContent='Background transcription unavailable.'
  mergeBackground(gated ? null : key)
}
function mergeBackground(updated) {
  const follow=atBottom()
  const turns=[...gatedText.values()].filter(part=>rows.has(part.key)).sort((a,b)=>a.offset-b.offset)
  const changed=new Set()
  line.replaceChildren()
  for (const pass of ungatedText.values()) {
    if (updated && updated!==pass.key && pass.previous?.size) continue
    const nearby=turns.filter(t=>t.offset<=pass.offset+21500 && t.offset+57000>=pass.offset)
    const targets=nearby.length ? nearby : turns.slice(-1)
    for (const id of pass.previous || []) {
      const row=rows.get(id)
      if (!row) continue
      row.backgroundWords=row.backgroundWords.filter(w=>w.pass!==pass.key)
      changed.add(row)
    }
    pass.previous=new Set()
    for (const item of backgroundInsertions(pass,targets)) {
      const row=rows.get(item.key)
      if (!row) { line.append(grayWord(item),' '); continue }
      pass.previous.add(item.key)
      row.backgroundWords??=[]
      row.backgroundWords.push({...item,pass:pass.key})
      changed.add(row)
    }
  }
  for (const row of changed) {
    row.backgroundWords.sort((a,b)=>a.index-b.index)
    if (showBackground) paintCaption(row)
  }
  displayBackground()
  if (follow) feed.scrollTop=feed.scrollHeight
}
function stop() {
  roomMeter.stop()
  if (node) node.port.onmessage = null
  gate?.finish()
  if (stream && continuous) room?.send('mute')
  stream?.getTracks().forEach(t => t.stop())
  context?.close()
  stream = context = node = gate = null
  $('mic').querySelector('span').textContent = 'Turn on mic'
  $('mic').classList.remove('on')
  rmsLine.hidden=true
  room?.identity(displayName,false)
}
function processFrame(frame, peak) {
  roomMeter.push(peak)
  const threshold=gateSlider.valueAsNumber
  const db = continuous ? frameLevel(frame) : gate.push(frame,threshold)
  if (continuous) {
    // One threshold sample followed by 20 ms of mono PCM.
    const compare=!background.hidden
    const packet=new Int16Array(compare?322:321)
    packet[0]=threshold
    if (compare) packet[1]=comparisonToken
    packet.set(frame,packet.length-320)
    room.send(packet)
  }
  rmsLine.hidden=false
  lastRms=db
  rmsLine.style.bottom=levelHeight(db,ceiling,floor)+'%'
}
$('mic').onclick = async () => {
  if (stream) return stop()
  if (!ready || context) return
  if (!window.isSecureContext) {
    $('notice').textContent = 'Microphones need HTTPS or localhost. This screen can still show captions.'
    return
  }
  $('mic').disabled = true
  $('notice').textContent = ''
  resetComparison()
  roomMeter.start()
  try {
    context = new AudioContext()
    await context.resume()
    await context.audioWorklet.addModule('capture.js?v=47fa9c98ef5b')
    stream = await openMic()
    if (!ready || page!=='live') return stop()
    roomMeter.live(stream.getAudioTracks()[0])
    stream.getAudioTracks()[0].onended = stop
    gate = liveGate(send)
    node = new AudioWorkletNode(context,'capture')
    node.port.onmessage = e => processFrame(e.data.frame,e.data.peak)
    context.createMediaStreamSource(stream).connect(node).connect(context.destination)
    $('mic').querySelector('span').textContent = 'Mute mic'
    $('mic').classList.add('on')
    room.identity(displayName,true)
  } catch (e) {
    stop()
    $('notice').textContent = 'Could not start microphone. '+e.message
  } finally { updateControls() }
}
let participants = 1
function state(info) {
  const wasReady=ready
  ready=info.ready && info.apple && !info.ended
  continuous=info.continuous
  background.hidden=!(ready && info.comparison && continuous)
  displayBackground()
  participants = info.count
  $('count').textContent = !participants ? 'Connecting…' : participants+' connected'
  setMode(ready)
  if (participants) $('livePage').classList.remove('connecting')
  $('status').textContent = info.ended ? 'Disconnected' : !info.ready ? 'Connecting…'
    : host ? 'Hosting' : info.local ? 'Transcribing' : 'Connected'
  $('files').hidden = !(ready && info.local) && !clips
  if (wasReady && !ready && stream) stop()
  if (!context || stream) updateControls()
}
function providers(members,chosen) {
  $('providers').hidden = members.length < 2
  $('provider').replaceChildren(...members.map(m=>new Option(
    m.apple ? 'Apple Speech · '+(m===members[0] ? 'This device' : m.name+' · '+m.id.slice(0,4)) : 'No transcription device',m.id)))
  $('provider').value = chosen
}
let room
try {
  room = await createRoom({invite:location.hash.slice(1),apple,audio:receive,caption:render,comparison,
    state,providers,profile:displayName,rosterChanged,network:message=>$('network').textContent=message,
    onConversation(next,switched){
      conversation = next
      $('conversationName').textContent=next.name+' · #'+next.id.slice(0,6)
      $('liveCode').textContent=room.room.length===5 ? '· Room '+room.room : ''
      if (!switched) {
        for (const track of tracks.values()) track.info.conversation.name=next.name
        for (const turn of active.values()) turn.metadata.conversation.name=next.name
        try { localStorage.setItem('together.liveName.'+next.id,next.name) } catch {}
        if (page==='history') listRecordings()
        return
      }
      speakerIds.clear()
      rows.clear()
      feed.replaceChildren()
      $('empty').hidden = false
      $('latest').hidden = true
      $('clear').click()
    },
    beforeSwitch(){
      resetComparison()
      gate?.finish()
      for (const id of tracks.keys()) finishTrack(id)
      for (const [id,turn] of active) {
        complete(turn)
        active.delete(id)
      }
    }})
  $('newConversation').hidden = !host
  $('newConversation').onclick = ()=>{
    $('newName').value=''
    $('newName').placeholder='Conversation '+(conversation.number+1)
    $('newDialog').showModal()
  }
  $('cancelNew').onclick=()=>$('newDialog').close()
  $('newForm').onsubmit=e=>{
    e.preventDefault()
    room.startConversation($('newName').value)
    $('newDialog').close()
  }
  $('provider').onchange = () => room.select($('provider').value)
  $('roomCode').onclick = () => $('roomCode').select()
  $('site').oninput = () => { remember('site',$('site').value); showInvite(room.room) }
  showInvite(room.room)
  if (!location.hash) history.replaceState(null,'','#'+room.room)
} catch (e) {
  $('livePage').classList.remove('connecting')
  $('network').textContent = 'Cannot start sharing. '+e.message
  $('sharing').hidden = true
}
window.addEventListener('pagehide', () => {
  stopReplay()
  stop()
  for (const id of tracks.keys()) finishTrack(id)
  room?.close()
})

async function recordings() {
  if (!config.local) return (await localClips('list')).sort((a,b)=>b.time-a.time)
  return (await fetch('examples').then(r=>r.json())).items
}
function showPage(next) {
  if (page===next) return
  stopReplay()
  if (next!=='live' && stream) stop()
  pauseOthers()
  disposeLibrary()
  page=next
  listVersion++
  selectedGroup=null
  $('livePage').hidden = page!=='live'
  $('dialog').hidden = page==='live'
  for(const [id,key] of [['liveTab','live'],['historyTab','history']]) {
    $(id).setAttribute('aria-current',page===key?'page':'false')
  }
  if(page!=='live') listRecordings()
  else $('latest').click()
  window.scrollTo(0,0)
}
$('liveTab').onclick=()=>showPage('live')
$('historyTab').onclick=()=>showPage('history')
$('refreshLibrary').onclick=()=>listRecordings()
$('cancelLabel').onclick=()=>$('labelDialog').close()
async function readAudio(item,signal) {
  if (!config.local) return item.blob
  const response=await fetch('examples/'+item.id,{signal})
  if (!response.ok) throw Error('Audio unavailable')
  return response.blob()
}
async function deleteAudio(item) {
  if (!config.local) return localClips('delete',item)
  const res=await fetch('examples/'+item.id,{method:'DELETE',headers:{'X-Together':'audio'}})
  if (!res.ok) throw Error('Could not delete recording')
}
async function listRecordings() {
  for (const track of tracks.values()) flushTrack(track)
  const version=++listVersion
  const library = $('library')
  try {
    await Promise.allSettled([...saving])
    const items = await recordings()
    if (version!==listVersion) return
    const groups=groupClips(items)
    for (const group of groups) {
      try {
        group.name=localStorage.getItem('together.label.'+group.key) ||
          localStorage.getItem('together.liveName.'+group.key) || group.name
      } catch {}
    }
    const groupTitle=group=>group.room ? group.name+' · #'+group.key.slice(0,6) : group.name
    const show = group=>{
      disposeLibrary()
      library.replaceChildren()
      selectedGroup=group?.key
      for(const button of $('groupList').children) button.setAttribute('aria-pressed',button.dataset.key===selectedGroup)
      $('libraryTitle').textContent = group ? groupTitle(group) : 'No recordings yet'
      const roomHistory=group && group.key!=='examples'
      $('renameHistory').hidden=!roomHistory
      $('renameHistory').onclick=()=>{
        const input=$('historyLabel')
        input.value=group.name
        input.oninput=()=>input.setCustomValidity('')
        input.setCustomValidity('')
        $('labelDialog').showModal()
        input.select()
        $('labelForm').onsubmit=event=>{
          event.preventDefault()
          const name=input.value.trim()
          try { localStorage.setItem('together.label.'+group.key,name) }
          catch {
            input.setCustomValidity('Browser storage is unavailable. Could not save the label.')
            input.reportValidity()
            return
          }
          group.name=name
          $('libraryTitle').textContent=groupTitle(group)
          $('groupList').querySelector('[aria-pressed=true] b').textContent=groupTitle(group)
          filter()
          $('labelDialog').close()
        }
      }
      const list=group?.items || []
      if (roomHistory) {
        const count=new Set(list.map(i=>i.info.speakerId || i.info.speaker)).size
        const clips=list.filter(i=>!['track','background'].includes(i.info.kind)).length
        $('summary').textContent=count+' speaker'+(count===1?'':'s')+' · '+clips+' clip'+(clips===1?'':'s')
        library.append(speakerReview(list,{read:readAudio,openClip:showClip,pauseOthers,apple}))
        return
      }
      const duration=list.reduce((n,i)=>n+(i.info.durationMs||0),0)/1000
      $('summary').textContent=list.length ? list.length+' clip'+(list.length===1?'':'s')+' · '+duration.toFixed(1)+' s of audio' : 'New recordings will appear here.'
      list.forEach(item=>library.append(showClip(item)))
    }
    $('groupList').replaceChildren()
    for(const group of groups) {
      const button=document.createElement('button')
      button.dataset.key=group.key
      const title=document.createElement('b')
      title.textContent=groupTitle(group)
      const sub=document.createElement('span')
      sub.textContent=(group.room?(group.roomName||'Room')+' · ':'')+new Date(group.date).toLocaleString()
      const snippet=document.createElement('span')
      snippet.hidden=true
      button.append(title,sub,snippet)
      button.onclick=()=>show(group)
      $('groupList').append(button)
    }
    const search=$('historySearch')
    function filter() {
      const query=search.value.trim().toLowerCase()
      let count=0
      groups.forEach((group,i)=>{
        const button=$('groupList').children[i]
        const snippet=button.lastChild
        const hit=query && group.items.find(item=>item.info.transcript?.toLowerCase().includes(query))
        snippet.hidden=!hit
        if (hit) {
          const text=hit.info.transcript
          const start=Math.max(0,text.toLowerCase().indexOf(query)-26)
          snippet.textContent=(start?'…':'')+text.slice(start,start+86)+(text.length>start+86?'…':'')
        }
        const match=!query || hit || [groupTitle(group),group.roomName,group.key].some(v=>v?.toLowerCase().includes(query)) ||
          group.items.some(({info,sentence})=>[info.conversation?.name,info.speaker,sentence]
            .some(v=>typeof v==='string' && v.toLowerCase().includes(query)))
        button.hidden=!match
        if (match) count++
      })
      $('matches').textContent=query ? count+' of '+groups.length+' conversations' : ''
    }
    search.oninput=filter
    filter()
    show(groups.find(g=>g.key===selectedGroup)||groups[0])
    function showClip(item,playRange) {
      const row = document.createElement('article')
      row.dataset.id = item.id
      if (playRange) {
        row.className='compactClip'
        review(row,item,'examples/'+item.id,playRange)
        return row
      }
      const top = document.createElement('div')
      top.className = 'row'
      const remove = document.createElement('button')
      remove.textContent = 'Delete'
      const url = config.local ? 'examples/'+item.id : URL.createObjectURL(item.blob)
      const audio = document.createElement('audio')
      audio.controls = true
      audio.preload = 'none'
      audio.src = url
      audio.onplay = () => pauseOthers(audio)
      remove.onclick = async () => {
        const retained=item.info.trackId?' Audio in the full mic recording is separate.':''
        if (!confirm('Delete this clip and its reference text permanently?'+retained+'\n\n'+item.sentence)) return
        audio.pause()
        remove.disabled = true
        try {
          await deleteAudio(item)
          await listRecordings()
        } catch {
          remove.disabled = false
          remove.textContent = 'Retry delete'
        }
      }
      const when = new Date(item.time*1000)
      const clipTime = (item.info.startedAt && !item.info.estimated ? '' : 'Saved ')+when.toLocaleString()
      const duration = item.info.durationMs ? ' · '+(item.info.durationMs/1000).toFixed(2)+' s' : ''
      top.append((item.info.speaker || 'Example')+' · '+clipTime+duration,remove)
      row.append(top)
      if (!item.info.speaker && !item.info.conversation) {
        const meta = document.createElement('p')
        const {device,microphone,note,importedAt} = item.info
        meta.textContent = [device || 'Unknown device',microphone,note,importedAt && 'Imported'].filter(Boolean).join(' · ')
        row.append(meta)
      }
      row.append(audio)
      review(row,item,url,rangePlayer(audio))
      return row
    }
  } catch { library.textContent = 'Could not load the recordings.' }
}
function pauseOthers(current) {
  for (const el of $('dialog').querySelectorAll('audio')) if (el !== current) el.pause()
}


function disposeLibrary() {
  for (const row of $('library').children) row.cleanup?.()
}
function updateResult(id,data) {
  $('library').querySelector('.speakerReview')?.update(id,data)
  if ($('historySearch').value) $('historySearch').oninput?.()
  const row = $('library').querySelector('[data-id="'+id+'"]')
  row?.result(data)
}
function review(row,item,url,playRange) {
  const compact=row.classList.contains('compactClip')
  row.append($('review').content.cloneNode(true))
  const find = sel=>row.querySelector(sel)
  const reference = find('textarea')
  const saveRef = find('.reference')
  reference.value = item.sentence
  row.result = data=>{
    Object.assign(item.info,data)
    const detail=analysis(item.info,url,playRange)
    const old=find('.analysis')
    if (old) {
      old.dispose()
      old.replaceWith(detail)
    } else find('.actual').after(detail)
    const {transcript,firstMs} = item.info
    const timing = firstMs==null ? '' : ' · first text '+(firstMs/1000).toFixed(2)+' s'
    const error=transcript===undefined?'':score(item.sentence,transcript)
    find('.actual').textContent = transcript===undefined || compact ? '' :
      'Apple'+timing+error+' — '+(transcript || 'No speech detected')
  }
  row.result({})
  reference.oninput = ()=>{
    saveRef.disabled = reference.value===item.sentence
    saveRef.textContent = 'Save reference'
  }
  saveRef.onclick = async ()=>{
    const sentence = reference.value.trim()
    saveRef.disabled = reference.disabled = true
    try {
      await patch(item.id,{sentence})
      item.sentence = reference.value = sentence
      $('library').querySelector('.speakerReview')?.update(item.id,{})
      saveRef.textContent = 'Saved'
      row.result({})
    } catch {
      saveRef.textContent = 'Retry save'
      saveRef.disabled = false
    } finally { reference.disabled = false }
  }
  row.cleanup = ()=>{
    find('.analysis')?.dispose?.()
    if (!config.local) URL.revokeObjectURL(url)
    for (const el of row.querySelectorAll('audio')) el.pause()
  }
}
