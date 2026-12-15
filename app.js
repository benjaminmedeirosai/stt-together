import {LiveSpeech,postAudio,replay,score,localClips} from './speech.js'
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
    ? 'Start speaking for live captions. The sample uses simulated words.'
    : 'Turn on a microphone or try a sample. Speech will appear as numbered words.'
}
setMode(apple)
if (!config.local) {
  $('examples').textContent = 'Recordings'
  $('title').textContent = 'Recordings'
  $('recordPanel').hidden = true
  $('recordNotice').textContent = 'Only clips processed here are stored in this browser. When using Apple Speech, review recordings on the Mac.'
}
if (!isSecureContext) {
  $('micHelp').hidden = false
  if (host) $('notice').textContent = 'Open the full invite link from the Mac to join its room.'
}
async function patch(id,data) {
  if (!config.local) return localClips('reference',{id,...data})
  const res = await fetch('examples/'+id,{method:'PATCH',headers:{'X-Together':'audio'},body:JSON.stringify(data)})
  if (!res.ok) throw Error('Could not update recording')
}
function hex(value) {
  return Array.from(new TextEncoder().encode(value),x=>x.toString(16).padStart(2,'0')).join('')
}
async function archive(blob, speaker, reference, result) {
  if (!config.local) {
    return localClips('save',{id:crypto.randomUUID(),time:Date.now()/1000,blob,
      sentence:reference,info:{speaker}})
  }
  // Save the audio even when the analyzer fails.
  const item = await postAudio('examples',blob,{'X-Speaker':hex(speaker),'X-Sentence':hex(reference)})
  if (result) {
    result.then(async data=>{
      await patch(item.id,data)
      if ($('dialog').open) updateResult(item.id,data)
    }).catch(()=>{ $('notice').textContent='Audio saved. Live transcript unavailable for this clip.' })
  }
  return item
}
function complete(turn) {
  if (!turn.frames.length) return
  save(turn)
  if (turn.sample) return
  const blob = wav(turn.frames)
  const result = turn.live?.finish(blob)
  archive(blob,turn.name,'',result).catch(()=>{
    $('notice').textContent='Could not auto-save a clip. Download it from Clips before leaving.'
  })
  if (result) result.then(data=>turn.show(data.transcript || '[No speech detected]',false))
    .catch(()=>turn.show('[Apple Speech unavailable]',false))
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
  row.classList.toggle('partial',!!msg.partial)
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
    if (turn) complete(turn)
    const next = {id:crypto.randomUUID(),name,color,frames:[],words:[],sample:data.startsWith('sample:')}
    next.show = (text,partial=true)=>publish({id:next.id,name,color,text,partial})
    if (apple && !next.sample) {
      next.live = new LiveSpeech(next.show)
      next.show('Listening…')
    }
    active.set(id,next)
  } else if (turn) {
    if (data === 'word' && turn.words.length < 250) {
      if (turn.live) return
      turn.words.push('word '+(turn.words.length+1))
      publish({id:turn.id,name:turn.name,color:turn.color,text:turn.words.join(' ')})
    } else if (data === 'end') {
      complete(turn)
      active.delete(id)
    } else if (data?.byteLength === 640 && turn.frames.length < 760) {
      turn.frames.push(data)
      turn.live?.push(data)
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
        complete(turn)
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
  finishTake(true)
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
  $('dialog').scrollTop=0
  listExamples()
}
$('dismiss').onclick = () => $('dialog').close()
$('dialog').onclose = () => {
  finishTake(true)
  pauseOthers()
  cancelReplays()
  resetTake()
}
function finishTake(keep) {
  if (!capture) return
  exampleMeter.stop()
  const {ctx,source,worklet,frames,live} = capture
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
  const current = generation
  const result = live?.finish(take)
  result?.then(data=>{
    if (generation===current) $('comparison').textContent='Apple Speech — '+(data.transcript || 'No speech detected')
  }).catch(()=>{ if (generation===current) $('comparison').textContent='Apple Speech unavailable.' })
  saveTake(result)
}
async function saveTake(result) {
  const current = generation
  $('record').disabled = $('sentence').disabled = $('save').disabled = true
  try {
    await archive(take,'',$('sentence').value.trim(),result)
    if (current!==generation) return
    resetTake()
    $('sentence').value = ''
    $('sentence').disabled = false
    $('sentence').focus()
    exampleMeter.start()
    exampleMeter.stop()
    $('saved').textContent = 'Saved. Review your take below.'
    $('save').hidden = true
    await listExamples()
  } catch {
    $('save').hidden = false
    $('saved').textContent = 'Save failed. Retry before closing.'
  } finally {
    $('record').disabled = $('sentence').disabled = $('save').disabled = false
  }
}
$('save').onclick = () => saveTake()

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
    const current = generation
    if (apple) session.live = new LiveSpeech(text=>{
      if (current===generation) $('comparison').textContent='Apple Speech — '+text
    })
    exampleMeter.live(source.getAudioTracks()[0])
    source.getAudioTracks()[0].onended = () => finishTake(true)
    const worklet = session.worklet = new AudioWorkletNode(ctx,'capture')
    worklet.port.onmessage = e => {
      exampleMeter.push(e.data.peak)
      frames.push(e.data.frame)
      session.live?.push(e.data.frame)
      if (frames.length % 50 === 0) $('record').textContent = 'Stop recording · '+frames.length/50+' s'
      if (frames.length === 3000) finishTake(true)
    }
    ctx.createMediaStreamSource(source).connect(worklet).connect(ctx.destination)
    $('record').disabled = false
    $('record').textContent = 'Stop recording'
    $('record').classList.add('on')
  } catch (e) {
    if (capture !== session) return
    finishTake(true)
    $('saved').textContent = e.message
  }
}
async function listExamples() {
  const library = $('library')
  try {
    const items = config.local ? (await fetch('examples').then(r=>r.json())).items
      : (await localClips('list')).sort((a,b)=>b.time-a.time)
    $('libraryTitle').textContent = 'Saved recordings ('+items.length+')'
    cancelReplays()
    library.replaceChildren()
    if (!items.length) library.textContent = 'No saved examples yet.'
    for (const item of items) {
      const row = document.createElement('article')
      const top = document.createElement('div')
      top.className = 'row'
      const remove = document.createElement('button')
      remove.textContent = 'Delete'
      const url = config.local ? 'examples/'+item.id : URL.createObjectURL(item.blob)
      row.dataset.id = item.id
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
          if (config.local) {
            const res = await fetch(url,{method:'DELETE',headers:{'X-Together':'audio'}})
            if (!res.ok) throw Error()
          } else await localClips('delete',item)
          row.cleanup()
          row.remove()
          $('libraryTitle').textContent = 'Saved recordings ('+library.childElementCount+')'
        } catch {
          remove.disabled = false
          $('saved').textContent = 'Could not delete this example.'
        }
      }
      top.append((item.info.speaker || 'Example')+' · '+new Date(item.time*1000).toLocaleString(),remove)
      row.append(top,audio)
      review(row,item,url)
      library.append(row)
    }
  } catch { library.textContent = 'Could not load the saved examples.' }
}
function pauseOthers(current) {
  for (const el of $('dialog').querySelectorAll('audio')) if (el !== current) el.pause()
}
$('playback').onplay = () => pauseOthers($('playback'))

function cancelReplays() {
  for (const row of $('library').children) row.cleanup?.()
}
function updateResult(id,data) {
  const row = $('library').querySelector('[data-id="'+id+'"]')
  row?.result(data)
}
function review(row,item,url) {
  row.append($('review').content.cloneNode(true))
  const find = sel=>row.querySelector(sel)
  const reference = find('textarea')
  const saveRef = find('.reference')
  const run = find('.run')
  const trim = find('[type=checkbox]')
  const [gateInput,pauseInput] = row.querySelectorAll('[type=number]')
  const tests = []
  find('a').href = url
  find('a').download = item.id+'.wav'
  reference.value = item.sentence
  row.result = data=>{
    Object.assign(item.info,data)
    const {transcript,firstMs} = item.info
    const timing = firstMs==null ? '' : ' · first text '+(firstMs/1000).toFixed(2)+' s'
    find('.actual').textContent = transcript===undefined ? '' :
      'Apple'+timing+score(item.sentence,transcript)+' — '+(transcript || 'No speech detected')
    for (const render of tests) render()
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
      saveRef.textContent = 'Saved'
      row.result({})
    } catch {
      saveRef.textContent = 'Retry save'
      saveRef.disabled = false
    } finally { reference.disabled = false }
  }
  find('.lab').hidden = !apple
  trim.onchange = ()=>find('.settings').hidden = !trim.checked
  let controller
  const previews = []
  row.cleanup = ()=>{
    controller?.abort()
    if (!config.local) URL.revokeObjectURL(url)
    for (const url of previews) URL.revokeObjectURL(url)
    for (const el of row.querySelectorAll('audio')) el.pause()
  }
  run.onclick = async ()=>{
    if (controller) return controller.abort()
    if (trim.checked && ![gateInput,pauseInput].every(i=>i.value && i.reportValidity())) return
    controller = new AbortController()
    const {signal} = controller
    const mode = find('select').value
    const threshold = trim.checked ? gateInput.valueAsNumber : null
    const pauseMs = pauseInput.valueAsNumber
    const panel = document.createElement('section')
    const label = document.createElement('b')
    label.textContent = find('select').selectedOptions[0].textContent+
      (threshold===null ? '' : ' · '+threshold+' dBFS / '+pauseMs+' ms')
    const timeline = document.createElement('div')
    timeline.className = 'timeline'
    const summary = document.createElement('p')
    summary.textContent = 'Processing…'
    panel.append(label,summary,timeline)
    find('.results').prepend(panel)
    run.textContent = 'Stop comparison'
    try {
      const response = await fetch(url)
      if (!response.ok) throw Error('Recording unavailable.')
      const start = performance.now()
      const result = await replay(await response.blob(),{mode,threshold,pauseMs,signal,
        progress(time,text){
          const line = document.createElement('p')
          line.textContent = (mode==='live' ? ((performance.now()-start)/1000).toFixed(2)+' s' : time)+' — '+(text || '…')
          timeline.append(line)
          timeline.scrollTop = timeline.scrollHeight
        }})
      if (signal.aborted) { summary.textContent='Stopped'; return }
      const render = ()=>{
        const timing = result.firstMs==null ? '' : ' · first text '+(result.firstMs/1000).toFixed(2)+' s'
        summary.textContent = result.duration+timing+(result.partial ? ' · last window only' : score(item.sentence,result.text))+
          ' — '+(result.text || 'No speech detected')
      }
      tests.push(render)
      render()
      if (threshold!==null) {
        const preview = document.createElement('audio')
        preview.controls = true
        preview.src = URL.createObjectURL(result.audio)
        previews.push(preview.src)
        preview.onplay = ()=>pauseOthers(preview)
        panel.append(preview)
      }
    } catch (e) { summary.textContent = e.message }
    finally { run.textContent='Run comparison'; controller=null }
  }
}
