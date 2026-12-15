import {createRoom,validRoom} from './room.js'
import {Gate, wav, PeakHistory} from './gate.js'

const $ = id => document.getElementById(id)
const host = !location.hash
const config = ['localhost','127.0.0.1'].includes(location.hostname)
  ? await fetch('config').then(r=>r.json()).catch(()=>({})) : {}
const apple = !!config.apple
function setMode(enabled) {
  if (!window.isSecureContext) $('empty').querySelector('h2').textContent = 'Waiting for captions'
  $('mode').textContent = enabled ? 'Apple Speech · English' : 'Simulated text'
  $('empty').querySelector('p').textContent = !window.isSecureContext
    ? 'Captions from the room will appear here. You can also try a sample.'
    : enabled
    ? 'Speak, then pause for captions. The sample uses simulated words.'
    : 'Turn on a microphone or try a sample. Speech will appear as numbered words.'
}
setMode(apple)
$('examples').hidden = !config.local
if (!isSecureContext) {
  $('micHelp').hidden = false
  if (host) $('notice').textContent = 'Open the full invite link from the Mac to join its room.'
}
async function postAudio(path, blob, headers={}) {
  const response = await fetch(path,{method:'POST',body:blob,headers:{'X-Together':'audio',...headers}})
  if (!response.ok) throw Error('Audio request failed')
  return response.json()
}
async function transcribe(turn) {
  const {id,name,color} = turn
  try {
    const result = await postAudio('transcribe',wav(turn.frames))
    publish({id,name,color,text:result.text || '[No speech detected]'})
  } catch {
    publish({id,name,color,text:'[Apple Speech unavailable]'})
  }
}
const active = new Map(), rows = new Map()
const colors = ['#a6f2c3','#ffc59e','#9edcff','#e1bdff','#f4e090','#ffbcd7','#aff3ed','#d7d7ff']
let clips = 0, ready = host
const myName = () => $('name').value.trim() || (host ? 'Host' : 'Guest')
$('name').value = host ? 'Host' : ''
$('files').hidden = !host
$('status').textContent = host ? 'Hosting' : 'Joining…'
$('hint').textContent = host ? 'Open the invite link in another tab for a display without a microphone. Closing this host tab ends the room.' : 'You can follow captions without enabling your microphone.'
function updateControls() {
  $('mic').disabled = !ready || !window.isSecureContext
  $('sample').disabled = !ready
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
$('site').value = config.public_url || ''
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
$('joinForm').onsubmit = event => {
  event.preventDefault()
  const token = $('joinLink').value.trim().split('#').pop()
  if (!validRoom(token)) {
    $('joinHint').textContent = 'Paste a complete Together invite link.'
    return
  }
  if ((clips || stream || participants>1) && !confirm('Leave this room and discard any unsaved clips?')) return
  location.hash = token
  location.reload()
}
const feed = $('feed')
const atBottom = () => feed.scrollHeight - feed.scrollTop - feed.clientHeight < 30
feed.onscroll = () => $('latest').hidden = atBottom()
$('latest').onclick = () => feed.scrollTop = feed.scrollHeight
function resize(delta) {
  const follow = atBottom()
  $('screen').style.setProperty('--size', Math.max(22, Math.min(104, parseFloat(getComputedStyle(feed).fontSize)+delta))+'px')
  if (follow) $('latest').click()
}
$('larger').onclick = () => resize(6)
$('smaller').onclick = () => resize(-6)
const screenBox = $('screen')
function expand(on) {
  screenBox.classList.toggle('big', on)
  $('expand').textContent = on ? 'Exit' : '⛶  Full screen'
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

function render(msg) {
  const follow = atBottom()
  $('empty').hidden = true
  let row = rows.get(msg.id)
  if (!row) {
    row = document.createElement('article')
    const label = document.createElement('b')
    label.style.color = colors[msg.color]
    label.textContent = msg.name
    row.append(label,document.createElement('span'))
    feed.append(row)
    rows.set(msg.id,row)
    if (rows.size > 100) {
      feed.firstChild.remove()
      rows.delete(rows.keys().next().value)
    }
  }
  row.lastChild.textContent = msg.text
  if (follow) feed.scrollTop = feed.scrollHeight
  $('latest').hidden = atBottom()
}
function publish(msg) { room.publish(msg) }
function save(turn) {
  if (!turn.frames.length) return
  const link = document.createElement('a')
  link.href = URL.createObjectURL(wav(turn.frames))
  link.download = 'clip-'+(++clips)+'-'+turn.name.replace(/[^a-z0-9_-]/gi,'_')+'.wav'
  link.textContent = '↓ '+turn.name+' · '+(turn.frames.length/50).toFixed(2)+' s · WAV'
  if (clips === 1) $('downloads').replaceChildren()
  $('downloads').prepend(link)
  $('clear').disabled = false
  $('clips').textContent = 'Clips ('+clips+')'
}
$('clear').onclick = () => {
  for (const a of $('downloads').children) URL.revokeObjectURL(a.href)
  $('downloads').textContent = 'Recorded WAV files will appear here.'
  $('clips').textContent = 'Clips (0)'
  clips = 0
  $('clear').disabled = true
}
// Host-side transcription boundary. Only gated PCM and control messages reach here.
function receive(id, data, color) {
  const turn = active.get(id)
  if (typeof data === 'string' && /^(start|sample):/.test(data)) {
    const name = data.slice(data.indexOf(':')+1).slice(0,30) || 'Guest'
    active.set(id,{id:crypto.randomUUID(),name,color,frames:[],words:[],real:apple && data.startsWith('start:')})
  } else if (turn) {
    if (data === 'word' && turn.words.length < 250) {
      if (turn.real) {
        if (!turn.words.length) {
          turn.words.push('…')
          publish({id:turn.id,name:turn.name,color:turn.color,text:'Listening…'})
        }
        return
      }
      turn.words.push('word '+(turn.words.length+1))
      publish({id:turn.id,name:turn.name,color:turn.color,text:turn.words.join(' ')})
    } else if (data === 'end') {
      save(turn)
      if (turn.real && turn.frames.length) transcribe(turn)
      active.delete(id)
    } else if (data?.byteLength === 640 && turn.frames.length < 760) {
      turn.frames.push(data)
    }
  }
}
function send(data) {
  if (data === 'start') data = (stream ? 'start:' : 'sample:')+myName()
  room.send(data)
}

const supported = navigator.mediaDevices?.getSupportedConstraints() || {}
const preferences = {noiseSuppression:false, autoGainControl:false, echoCancellation:false}

function monitor(root) {
  root.append($('monitor').content.cloneNode(true))
  const output = root.querySelector('output')
  const bars = root.querySelector('.bars')
  const checks = root.querySelectorAll('input')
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
    roomMeter.refresh(false)
    exampleMeter.refresh(false)
  }
  refresh(false)
  // A full-scale sample indicates possible clipping, not proof of distortion.
  const color = peak => peak >= 0.9999 ? 'limit' : peak >= 10**(-3/20) ? 'hot' : peak ? 'signal' : ''
  function draw() {
    levels.bars.forEach((peak,i) => {
      const bar = bars.children[i]
      bar.className = color(peak)
      bar.style.height = 100 * Math.sqrt(Math.min(1,peak))+'%'
    })
    const peak = Math.max(...levels.bars)
    output.className = color(peak)
    const label = peak ? (20*Math.log10(peak)).toFixed(1)+' dBFS' : '— dBFS'
    output.textContent = output.className === 'limit' ? 'Clip risk · 0 dBFS' : label
  }
  return {
    refresh,
    start() { levels = new PeakHistory(); draw(); refresh(true) },
    live(track) { refresh(true, track.getSettings()) },
    push(peak) { if (levels.push(peak)) draw() },
    stop() { levels.flush(); draw(); refresh(false) }
  }
}
const roomMeter = monitor($('roomInput'))
const exampleMeter = monitor($('exampleInput'))
function openMic() {
  return navigator.mediaDevices.getUserMedia({audio:{channelCount:1,...preferences}})
}

let stream, context, node, gate
$('threshold').oninput = () => $('db').textContent = $('threshold').value+' dBFS'
$('threshold').oninput()
function stop() {
  roomMeter.stop()
  if (node) node.port.onmessage = null
  gate?.finish()
  stream?.getTracks().forEach(t => t.stop())
  context?.close()
  stream = context = node = gate = null
  $('mic').textContent = 'Turn on microphone'
  $('mic').classList.remove('on')
  $('meter').firstElementChild.style.width = 0
}
function processFrame(frame, peak) {
  roomMeter.push(peak)
  const db = gate.push(frame, Number($('threshold').value))
  $('meter').firstElementChild.style.width = Math.max(0,Math.min(100,(db+70)/60*100))+'%'
}
$('mic').onclick = async () => {
  if (stream) return stop()
  if (!window.isSecureContext) {
    $('notice').textContent = 'Microphones need HTTPS or localhost. This screen can still show captions.'
    return
  }
  $('mic').disabled = $('sample').disabled = true
  $('notice').textContent = ''
  roomMeter.start()
  try {
    context = new AudioContext()
    await context.resume()
    await context.audioWorklet.addModule('capture.js')
    stream = await openMic()
    if (!ready) return stop()
    roomMeter.live(stream.getAudioTracks()[0])
    stream.getAudioTracks()[0].onended = stop
    gate = new Gate(send)
    node = new AudioWorkletNode(context,'capture')
    node.port.onmessage = e => processFrame(e.data.frame,e.data.peak)
    context.createMediaStreamSource(stream).connect(node).connect(context.destination)
    $('mic').textContent = 'Mute microphone'
    $('mic').classList.add('on')
  } catch (e) {
    stop()
    $('notice').textContent = 'Could not start microphone. '+e.message
  } finally { updateControls() }
}
$('sample').onclick = () => {
  if (stream) stop()
  $('mic').disabled = $('sample').disabled = true
  gate = new Gate(send)
  roomMeter.start()
  let tick = 0
  const timer = setInterval(() => {
    if (!ready || tick >= 120) {
      clearInterval(timer)
      stop()
      updateControls()
      return
    }
    const tone = tick % 24 < 15 ? 18000 : 0
    processFrame(Int16Array.from({length:320},(_,i) => tone*Math.sin(i*Math.PI/40)),tone/32768)
    tick++
  },20)
}
let participants = 1
function state(info) {
  participants = info.count
  $('count').textContent = info.ended ? 'Disconnected' : participants+' connected'
  setMode(info.apple)
  $('status').textContent = info.ended ? 'Disconnected' : !info.ready ? 'Connecting…'
    : host ? 'Hosting' : info.local ? 'Transcribing' : 'Connected'
  $('files').hidden = !info.local && !clips
  if (ready && !info.ready) stop()
  ready = info.ready
  if (!gate || stream) updateControls()
}
function providers(members,chosen) {
  $('providers').hidden = members.length < 2
  $('provider').replaceChildren(...members.map(m=>new Option(
    (m.apple ? 'Apple Speech' : 'Simulated')+' · '+(m===members[0] ? 'This device' : 'Mac '+m.id.slice(0,6)),m.id)))
  $('provider').value = chosen
}
let room
try {
  room = createRoom({invite:location.hash.slice(1),apple,audio:receive,caption:render,
    state,providers,network:message=>$('network').textContent=message,
    beforeSwitch(){
      gate?.finish()
      for (const [id,turn] of active) {
        if (turn.real) publish({id:turn.id,name:turn.name,color:turn.color,text:'[Transcription device changed]'})
        active.delete(id)
      }
    }})
  $('provider').onchange = () => room.select($('provider').value)
  $('site').oninput = () => showInvite(room.room)
  showInvite(room.room)
  if (!host && apple) $('hint').textContent = 'This Mac can transcribe. Ask the room creator to select it under Room & invite.'
} catch (e) {
  $('network').textContent = 'Cannot start sharing. '+e.message
  $('sharing').hidden = true
}
window.addEventListener('pagehide', () => {
  stop()
  finishTake(false)
  room?.close()
})

// Examples use an isolated, ungated capture. Nothing is sent to room peers.
let take, capture, preview, generation = 0
function resetTake() {
  generation++
  if (preview) URL.revokeObjectURL(preview)
  preview = take = null
  $('playback').removeAttribute('src')
  $('playback').hidden = true
  $('comparison').textContent = $('saved').textContent = ''
  $('save').disabled = true
}
$('examples').onclick = () => {
  if (gate && !stream) return
  stop()
  $('dialog').showModal()
  listExamples()
}
$('dismiss').onclick = () => $('dialog').close()
$('dialog').onclose = () => {
  finishTake(false)
  pauseOthers()
  resetTake()
}
function finishTake(keep) {
  if (!capture) return
  exampleMeter.stop()
  const {ctx,source,worklet,frames} = capture
  capture = null
  if (worklet) worklet.port.onmessage = null
  source?.getTracks().forEach(track => track.stop())
  ctx.close()
  $('record').classList.remove('on')
  $('record').textContent = 'Start recording'
  $('record').disabled = false
  if (!keep || !frames.length) return
  take = wav(frames)
  preview = URL.createObjectURL(take)
  $('playback').src = preview
  $('playback').hidden = false
  $('record').textContent = 'Record again'
  $('sentence').oninput()
  if (!config.apple) return
  const current = generation
  $('comparison').textContent = 'Transcribing on this Mac…'
  postAudio('transcribe',take).then(({text})=>{
    if (generation === current) $('comparison').textContent = 'Apple Speech — '+(text || 'No speech detected')
  }).catch(()=>{
    if (generation === current) $('comparison').textContent = 'Apple Speech unavailable. You can still save this take.'
  })
}
$('record').onclick = async () => {
  if (capture) return finishTake(true)
  resetTake()
  pauseOthers()
  const session = capture = {ctx:new AudioContext(),frames:[]}
  exampleMeter.start()
  const {ctx,frames} = session
  $('record').disabled = true
  try {
    await ctx.resume()
    await ctx.audioWorklet.addModule('capture.js')
    const source = await openMic()
    if (capture !== session) return source.getTracks().forEach(track=>track.stop())
    session.source = source
    exampleMeter.live(source.getAudioTracks()[0])
    source.getAudioTracks()[0].onended = () => finishTake(true)
    const worklet = session.worklet = new AudioWorkletNode(ctx,'capture')
    worklet.port.onmessage = e => {
      exampleMeter.push(e.data.peak)
      frames.push(e.data.frame)
      if (frames.length % 50 === 0) $('record').textContent = 'Stop recording · '+frames.length/50+' s'
      if (frames.length === 3000) finishTake(true)
    }
    ctx.createMediaStreamSource(source).connect(worklet).connect(ctx.destination)
    $('record').disabled = false
    $('record').textContent = 'Stop recording'
    $('record').classList.add('on')
  } catch (e) {
    if (capture !== session) return
    finishTake(false)
    $('saved').textContent = e.message
  }
}
$('sentence').oninput = () => $('save').disabled = !take || !$('sentence').value.trim()
$('save').onclick = async () => {
  const sentence = new TextEncoder().encode($('sentence').value.trim())
  const hex = Array.from(sentence,x=>x.toString(16).padStart(2,'0')).join('')
  const current = generation
  $('save').disabled = $('record').disabled = $('sentence').disabled = true
  try {
    const {folder} = await postAudio('examples',take,{'X-Sentence':hex})
    if (current === generation) {
      resetTake()
      $('sentence').value = ''
      $('sentence').disabled = false
      $('sentence').focus()
      exampleMeter.start()
      exampleMeter.stop()
      $('saved').textContent = 'Saved in '+folder
      listExamples()
      $('record').textContent = 'Start recording'
    }
  } catch {
    if (current === generation) $('saved').textContent = 'Save failed. Please retry.'
  } finally {
    $('record').disabled = $('sentence').disabled = false
    $('sentence').oninput()
  }
}

async function listExamples() {
  const library = $('library')
  try {
    const {items} = await fetch('examples').then(r=>r.json())
    $('libraryTitle').textContent = 'Saved examples ('+items.length+')'
    library.replaceChildren()
    if (!items.length) library.textContent = 'No saved examples yet.'
    for (const item of items) {
      const row = document.createElement('article')
      const top = document.createElement('div')
      top.className = 'row'
      const remove = document.createElement('button')
      remove.textContent = 'Delete'
      const url = 'examples/'+item.id
      const text = document.createElement('p')
      text.textContent = item.sentence
      const audio = document.createElement('audio')
      audio.controls = true
      audio.preload = 'none'
      audio.src = url
      audio.onplay = () => pauseOthers(audio)
      remove.onclick = async () => {
        if (!confirm('Delete this recording and its reference text permanently?\n\n'+item.sentence)) return
        audio.pause()
        remove.disabled = true
        try {
          const res = await fetch(url,{method:'DELETE',headers:{'X-Together':'audio'}})
          if (!res.ok) throw Error()
          await listExamples()
        } catch {
          remove.disabled = false
          $('saved').textContent = 'Could not delete this example.'
        }
      }
      top.append(new Date(item.time*1000).toLocaleString(),remove)
      row.append(top,text,audio)
      library.append(row)
    }
  } catch { library.textContent = 'Could not load the saved examples.' }
}
function pauseOthers(current) {
  for (const el of $('dialog').querySelectorAll('audio')) if (el !== current) el.pause()
}
$('playback').onplay = () => pauseOthers($('playback'))
