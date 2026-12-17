// The coordinator owns membership. A selected Mac receives audio directly and
// returns only caption messages to the coordinator for distribution.
const random = () => Array.from(crypto.getRandomValues(new Uint8Array(16)),
  n => n.toString(16).padStart(2,'0')).join('')
const shortCode = /^[A-Za-z0-9]{5}$/
export const validRoom = code => shortCode.test(code) || /^[a-f0-9]{32}\.[a-f0-9]{32}$/.test(code)
export function newCode() {
  const alphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'
  let code = ''
  while (code.length<5) {
    const n = crypto.getRandomValues(new Uint8Array(1))[0]
    if (n<248) code += alphabet[n%62]
  }
  return code
}

export async function roomKeys(code) {
  if (!validRoom(code)) throw Error('Invalid room link')
  if (!shortCode.test(code)) return code.split('.')
  // Keep the invite itself out of the signaling ID.
  const hash = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(code))
  return [Array.from(new Uint8Array(hash,0,16),n=>n.toString(16).padStart(2,'0')).join(''),code]
}

export async function createRoom({invite, apple, audio, caption, comparison, state, network, providers, beforeSwitch, onConversation, profile, rosterChanged}) {
  const room = invite || newCode()
  const [owner,secret] = await roomKeys(room)
  // A connection is disposable. The browser keeps one speaker key per room.
  const speakerKey='together.speaker.'+owner
  let speakerId=random()
  try {
    speakerId=localStorage.getItem(speakerKey) || speakerId
    localStorage.setItem(speakerKey,speakerId)
  } catch {}
  const resumeKey='together.resume'
  let resume
  try {
    const saved=JSON.parse(sessionStorage.getItem(resumeKey))
    if (saved?.owner===owner && performance.getEntriesByType('navigation')[0]?.type==='reload')
      resume=saved
    sessionStorage.removeItem(resumeKey)
  } catch {}
  const recent=new Map(), colors=new Map()
  let peer, id, host = false, timer, transferring = false
  const guests = new Map()
  const sources = new Map()
  let directAccepted=false
  let control, direct, chosen = owner, ended = false
  let members = []
  let roomName = 'Together room'
  function identity(name,mic) {
    profile = name
    const member=members.find(m=>m.id===id)
    if (!member || (member.name===name && member.mic===mic)) return
    if (host) {
      Object.assign(member,{name,mic})
      announce()
    } else if (control?.open) control.send({profile:{name,mic}})
  }
  function rename(name) {
    if (!host) return
    roomName=name
    announce()
  }
  let nextColor = 0
  // History never stores the signaling ID or invite secret.
  const roomId = random()
  let conversation = null
  function renameConversation(name) {
    name=name.trim().slice(0,80)
    if (host && conversation && name) announce(chosen,{...conversation,name})
  }
  function startConversation(name) {
    if (!host) return
    const number = (conversation?.number || 0)+1
    announce(chosen,{roomId:conversation?.roomId || roomId,id:random(),number,name:name?.trim().slice(0,80) || 'Conversation '+number,
      startedAt:Date.now()})
  }
  const options = label => ({label,reliable:true,serialization:'binary'})
  const connected = () => host || !!control?.open
  const receiver = () => host ? guests.get(chosen) : chosen === owner ? control : direct

  function refresh() {
    const local = chosen === id
    const available = connected() && (local || (receiver()?.open && (host || chosen===owner || directAccepted)))
    const provider=members.find(m=>m.id===chosen)
    state({ready:!!available,local,apple:!!provider?.apple,continuous:!!provider?.continuous,comparison:!!provider?.comparison,
      count:members.length,ended})
  }
  function remember(msg) {
    if (!conversation || msg.conversation!==conversation.id || typeof msg.text!=='string') return false
    recent.set(msg.id,msg)
    if (recent.size>100) recent.delete(recent.keys().next().value)
    caption(msg)
    return true
  }
  function distribute(msg) {
    if (!remember(msg)) return
    for (const ch of guests.values()) if (ch.open) ch.send({caption:msg})
  }
  function publish(msg) {
    if (!connected() || chosen !== id || ended) return
    if (host) distribute(msg)
    else if (control?.open) control.send({caption:msg})
  }
  function input(from, data) {
    const member = members.find(m=>m.id===from)
    if (!apple || !member || chosen!==id) return
    // Reply on the sender's audio channel. Never broadcast the ungated text.
    audio(from,data,member.color,member.name,msg=>{
      if (ended || chosen!==id) return
      if (from===id) return comparison(msg)
      const ch=host?guests.get(from):from===owner?control:sources.get(from)
      if (ch?.open) ch.send({comparison:msg})
    },member.speakerId)
  }
  function send(data) {
    if (!connected()) return
    if (chosen===id) return input(id,data)
    const ch = receiver()
    if (ch?.open) ch.send(data instanceof Int16Array ? data.buffer : data)
  }
  function cleanup(ch, fn) {
    const session = peer
    let closed = false
    const fail = () => {
      if (closed) return
      closed = true
      if (!ended && peer===session) fn()
      ch.close()
    }
    ch.peerConnection?.addEventListener('connectionstatechange',()=>{
      if (['closed','failed'].includes(ch.peerConnection?.connectionState)) fail()
    })
    ch.on('close',fail)
    ch.on('data',msg=>{ if (msg?.leave) fail() })
    ch.on('error',fail)
    setTimeout(()=>{ if (!ch.open) fail() },20000)
    return fail
  }

  function update(roster) {
    const changed = chosen !== roster.chosen
    const switched=roster.conversation?.id !== conversation?.id
    if (roster.conversation && (switched || roster.conversation.name!==conversation?.name)) {
      if (conversation && switched) beforeSwitch()
      if (switched) recent.clear()
      conversation = roster.conversation
      onConversation(conversation,switched)
      if (resume?.conversation?.id===conversation.id) {
        for (const msg of resume.captions) remember(msg)
      }
      resume=null
    }
    if (changed) {
      beforeSwitch()
      chosen = roster.chosen
      const old = direct
      direct = null
      old?.close()
    }
    members = roster.members
    for (const m of members) if (m.speakerId) colors.set(m.speakerId,m.color)
    roomName = roster.roomName || roomName
    rosterChanged({roomName,members,owner,id,chosen})
    for (const [from,ch] of sources) {
      if (chosen !== id || !members.some(m=>m.id===from)) ch.close()
    }
    if (!host && chosen !== owner && chosen !== id && !direct) {
      directAccepted=false
      const ch = direct = peer.connect(chosen, options('audio'))
      ch.on('open',()=>ch.send({secret}))
      ch.on('data',msg=>{
        if (msg?.accepted && ch===direct) { directAccepted=true; refresh() }
        if (msg?.comparison && ch===direct) comparison(msg.comparison)
      })
      cleanup(ch,()=>{
        if (direct!==ch) return
        direct = null
        refresh()
        network('Audio link lost. Rejoin the room or change transcription devices.')
      })
    }
    refresh()
  }
  function announce(next=chosen,current=conversation) {
    // Membership is in join order. Keep a valid manual choice across updates.
    const macs=members.filter(m=>m.apple && (m.id===owner || guests.get(m.id)?.open))
    if (!macs.some(m=>m.id===next)) next=macs[0]?.id ?? owner
    const roster = {heartbeat:true,members,chosen:next,conversation:current,roomName}
    // Notify the receiving Mac before any member starts sending to it.
    guests.get(next)?.send({roster})
    for (const [key,ch] of guests) if (ch.open && key!==next) ch.send({roster})
    update(roster)
    providers(macs,chosen,owner)
  }
  function select(next) {
    if (host && members.some(m=>m.id===next && m.apple)) announce(next)
  }
  function incoming(ch) {
    const session = peer
    const from = ch.peer
    const map = host ? guests : sources
    if ((!host && (!apple || ch.label!=='audio')) || (host && ch.label!=='room')) return ch.close()
    let accepted = false
    const timeout = setTimeout(()=>{ if (!accepted) ch.close() },15000)
    let watchdog
    const disconnect=cleanup(ch,()=>{
      clearTimeout(timeout)
      clearInterval(watchdog)
      if (map.get(from)!==ch) return
      map.delete(from)
      input(from,'mute')
      if (host) {
        members = members.filter(m=>m.id!==from)
        announce()
      }
    })
    // A closed Mac tab can leave WebRTC reporting an open channel.
    // Updated guests already ping every three seconds.
    let lastSeen=performance.now()
    ch.on('data',msg=>{
      if (peer!==session || ended || (accepted && map.get(from)!==ch)) return
      lastSeen=performance.now()
      if (!accepted) {
        if (msg?.secret !== secret || map.has(from)) return ch.close()
        accepted = true
        map.set(from,ch)
        if (host) {
          if (msg.apple && msg.heartbeat) {
            watchdog=setInterval(()=>{
              if (ended || session!==peer || map.get(from)!==ch) return clearInterval(watchdog)
              if (chosen===from && performance.now()-lastSeen>10000) disconnect()
            },1000)
          }
          const key=typeof msg.speakerId==='string' && /^[a-f0-9]{32}$/.test(msg.speakerId)?msg.speakerId:random()
          members.push({id:from,speakerId:key,apple:msg.apple===true,continuous:msg.continuous===true,comparison:msg.comparison===true,color:colors.get(key) || 1+nextColor++%7,
            name:String(msg.name || 'Guest').slice(0,30),mic:false})
          announce()
          // The ordered channel delivers the conversation before its captions.
          if (msg.resume===conversation?.id) {
            for (const saved of recent.values()) ch.send({caption:saved})
          }
        } else ch.send({accepted:true})
        return
      }
      if (host && msg?.ping) return ch.send({pong:true})
      if (host && from===chosen && msg?.comparison) return comparison(msg.comparison)
      if (host && msg?.profile) {
        const m=members.find(m=>m.id===from)
        if (!m) return
        m.name=String(msg.profile.name || 'Guest').slice(0,30)
        m.mic=msg.profile.mic===true
        return announce()
      }
      if (host && from===chosen && typeof msg?.caption?.text==='string') {
        distribute(msg.caption)
      } else input(from,msg)
    })
  }
  // PeerServer arbitrates concurrent claims for the fixed room ID. A busy
  // ID means someone is hosting, even if WebRTC has yet to connect.
  function connect(claim=true, priorityUntil=0) {
    if (ended) return
    id = claim ? owner : random()
    const session = peer = new Peer(id,{secure:true})
    const current = () => !ended && peer===session
    const timeout = setTimeout(()=>{
      if (current() && !session.open) retry('Signaling timed out. Retrying…')
    },15000)
    session.on('connection',ch=>{
      if (current()) incoming(ch)
      else ch.close()
    })
    session.on('open',()=>{
      clearTimeout(timeout)
      if (!current()) return
      network('')
      if (host || control) return
      if (claim) {
        host = true
        members = [{id,speakerId,apple,continuous:true,comparison:true,color:0,name:profile,mic:false}]
        nextColor = 0
        if (conversation) announce()
        else if (resume?.conversation) {
          roomName=resume.roomName
          announce(owner,resume.conversation)
        }
        else startConversation()
        return
      }
      const ch = control = session.connect(owner,options('room'))
      if (!ch) return retry('Host unavailable. Retrying…')
      // A vanished browser can leave a data channel apparently open.
      // Only probe hosts that advertise support for this protocol.
      let missed = 0, heartbeat
      const probe = () => {
        if (!current()) return clearInterval(heartbeat)
        if (!ch.open || ++missed>4) return retry('Host stopped responding. Reconnecting…')
        ch.send({ping:true})
      }
      const handshake = setTimeout(()=>{
        if (current() && !members.length) retry('Waiting for the host. Retrying…')
      },15000)
      ch.on('open',()=>{ if (current()) ch.send({secret,speakerId,apple,heartbeat:true,continuous:true,comparison:true,name:profile,
        resume:conversation?.id || resume?.conversation?.id || ''}) })
      ch.on('data',msg=>{
        if (!current()) return
        missed = 0
        if (msg?.pong) return
        if (msg?.comparison && chosen===owner) return comparison(msg.comparison)
        if (msg?.roster) {
          if (msg.roster.heartbeat && !heartbeat) heartbeat = setInterval(probe,3000)
          clearTimeout(handshake)
          update(msg.roster)
        } else if (msg?.successor) {
          clearInterval(heartbeat)
          if (msg.successor===id) retry('Taking over hosting…',700,true,Date.now()+4500)
          else retry('Changing hosts…',2300,false)
        }
        else if (msg?.caption) remember(msg.caption)
        else input(owner,msg)
      })
      cleanup(ch,()=>{
        clearTimeout(handshake)
        clearInterval(heartbeat)
        retry('Host disconnected. Finding a host…')
      })
    })
    session.on('disconnected',()=>{
      if (!current()) return
      network('Signaling offline. Reconnecting…')
      setTimeout(()=>{
        if (!current() || !session.disconnected) return
        if (session.destroyed) retry('Reconnecting…')
        else session.reconnect()
      },4000)
    })
    session.on('error',err=>{
      if (!current()) return
      clearTimeout(timeout)
      if (claim && err.type==='unavailable-id') {
        if (Date.now()<priorityUntil) return retry('Taking over hosting…',300,true,priorityUntil)
        return retry('Joining room…',0,false)
      }
      if (connected() && !session.destroyed && ['peer-unavailable','webrtc','network'].includes(err.type)) return
      retry('PeerJS connection issue ('+err.type+'). Retrying…',2000)
    })
  }
  function reset() {
    const old = peer
    peer = control = direct = null
    guests.clear()
    sources.clear()
    members = []
    host = transferring = false
    chosen = owner
    old?.destroy()
  }
  function retry(message,delay=600+Math.random()*700,claim=true,priorityUntil=0) {
    if (ended) return
    clearTimeout(timer)
    if (members.length) beforeSwitch()
    reset()
    rosterChanged({roomName,members,owner,id:null,chosen})
    refresh()
    network(message)
    timer = setTimeout(()=>connect(claim,priorityUntil),delay)
  }
  function transfer(next) {
    if (!host || transferring || !guests.get(next)?.open) return
    transferring = true
    for (const ch of guests.values()) if (ch.open) ch.send({successor:next})
    // Give the reliable channels time to flush before releasing the ID.
    timer = setTimeout(()=>retry('Changing hosts…',1800,false),500)
  }
  connect()
  return {room,send,publish,select,transfer,startConversation,renameConversation,identity,rename,close(){
    if (conversation) {
      try {
        sessionStorage.setItem(resumeKey,JSON.stringify({owner,roomName,conversation,captions:[...recent.values()]}))
      } catch {}
    }
    ended = true
    clearTimeout(timer)
    for (const ch of [control,direct,...guests.values(),...sources.values()]) {
      if (ch?.open) ch.send({leave:true})
    }
    reset()
  }}
}
