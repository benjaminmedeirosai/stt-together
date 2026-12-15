// The coordinator owns membership. A selected Mac receives audio directly and
// returns only caption messages to the coordinator for distribution.
const random = () => Array.from(crypto.getRandomValues(new Uint8Array(16)),
  n => n.toString(16).padStart(2,'0')).join('')
export const validRoom = id => /^[a-f0-9]{32}\.[a-f0-9]{32}$/.test(id)

export function createRoom({invite, apple, audio, caption, state, network, providers, beforeSwitch, onConversation, profile, rosterChanged}) {
  const host = !invite
  const id = random()
  const room = host ? id+'.'+random() : invite
  if (!validRoom(room)) throw Error('Invalid room link')
  const [owner,secret] = room.split('.')
  const peer = new Peer(id,{secure:true})
  const guests = new Map()
  const sources = new Map()
  let control, direct, chosen = owner, started = false, ended = false
  let members = [{id,apple,color:0,name:profile,mic:false}]
  let roomName = 'Together room'
  function identity(name,mic) {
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
  function startConversation(name) {
    if (!host) return
    const number = (conversation?.number || 0)+1
    announce(chosen,{roomId,id:random(),number,name:name?.trim().slice(0,80) || 'Conversation '+number,
      startedAt:Date.now()})
  }
  const options = label => ({label,reliable:true,serialization:'binary'})
  const connected = () => host || !!control?.open
  const receiver = () => host ? guests.get(chosen) : chosen === owner ? control : direct

  function refresh() {
    const local = chosen === id
    const available = connected() && (local || !!receiver()?.open)
    state({ready:available,local,apple:!!members.find(m=>m.id===chosen)?.apple,
      count:members.length,ended})
  }
  function distribute(msg) {
    caption(msg)
    for (const ch of guests.values()) if (ch.open) ch.send({caption:msg})
  }
  function publish(msg) {
    if (chosen !== id || ended) return
    if (host) distribute(msg)
    else if (control?.open) control.send({caption:msg})
  }
  function input(from, data) {
    const member = members.find(m=>m.id===from)
    if (member && chosen===id) audio(from,data,member.color)
  }
  function send(data) {
    if (chosen===id) return input(id,data)
    const ch = receiver()
    if (ch?.open) ch.send(data instanceof Int16Array ? data.buffer : data)
  }
  function cleanup(ch, fn) {
    let closed = false
    const fail = () => {
      if (closed) return
      closed = true
      fn()
      ch.close()
    }
    ch.on('close',fail)
    ch.on('data',msg=>{ if (msg?.leave) fail() })
    ch.on('error',fail)
    setTimeout(()=>{ if (!ch.open) fail() },20000)
  }

  function update(roster) {
    const changed = chosen !== roster.chosen
    if (roster.conversation && roster.conversation.id !== conversation?.id) {
      if (conversation) beforeSwitch()
      conversation = roster.conversation
      onConversation(conversation)
    }
    if (changed) {
      beforeSwitch()
      chosen = roster.chosen
      const old = direct
      direct = null
      old?.close()
    }
    members = roster.members
    roomName = roster.roomName || roomName
    rosterChanged({roomName,members,owner,id,chosen})
    for (const [from,ch] of sources) {
      if (chosen !== id || !members.some(m=>m.id===from)) ch.close()
    }
    if (!host && chosen !== owner && chosen !== id && !direct) {
      const ch = direct = peer.connect(chosen, options('audio'))
      ch.on('open',()=>ch.send({secret}))
      ch.on('data',msg=>{
        if (msg?.accepted && ch===direct) refresh()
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
    const roster = {members,chosen:next,conversation:current,roomName}
    // Notify the receiving Mac before any member starts sending to it.
    guests.get(next)?.send({roster})
    for (const [key,ch] of guests) if (ch.open && key!==next) ch.send({roster})
    update(roster)
    providers(members.filter(m=>m.apple || m.id===owner),chosen)
  }
  function select(next) {
    if (host && members.some(m=>m.id===next && (m.apple || next===owner))) announce(next)
  }
  function incoming(ch) {
    const from = ch.peer
    const map = host ? guests : sources
    if ((!host && (!apple || ch.label!=='audio')) || (host && ch.label!=='room')) return ch.close()
    let accepted = false
    const timeout = setTimeout(()=>{ if (!accepted) ch.close() },15000)
    cleanup(ch,()=>{
      clearTimeout(timeout)
      if (map.get(from)!==ch) return
      map.delete(from)
      input(from,'end')
      if (host) {
        members = members.filter(m=>m.id!==from)
        announce(chosen===from ? owner : chosen)
      }
    })
    ch.on('data',msg=>{
      if (!accepted) {
        if (msg?.secret !== secret || map.has(from)) return ch.close()
        accepted = true
        map.set(from,ch)
        if (host) {
          members.push({id:from,apple:msg.apple===true,color:1+nextColor++%7,
            name:String(msg.name || 'Guest').slice(0,30),mic:false})
          announce()
        } else ch.send({accepted:true})
        return
      }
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
  peer.on('connection',incoming)
  peer.on('open',()=>{
    network('')
    if (started) return
    started = true
    if (host) return announce()
    control = peer.connect(owner,options('room'))
    control.on('open',()=>control.send({secret,apple,name:profile}))
    control.on('data',msg=>{
      if (msg?.roster) update(msg.roster)
      else if (msg?.caption) caption(msg.caption)
      else input(owner,msg)
    })
    cleanup(control,()=>{
      ended = true
      direct?.close()
      refresh()
      network('Room closed or unreachable. Check the link and reload.')
    })
  })
  peer.on('disconnected',()=>{
    if (ended || peer.destroyed) return
    network('Signaling offline. Existing links can continue. Reconnecting…')
    setTimeout(()=>{ if (!ended && peer.disconnected && !peer.destroyed) peer.reconnect() },4000)
  })
  peer.on('error',err=>{
    if (!ended) network('PeerJS connection issue ('+err.type+'). Check your connection and room link.')
  })
  if (host) startConversation()
  return {room,send,publish,select,startConversation,identity,rename,close(){
    ended = true
    for (const ch of [control,direct,...guests.values(),...sources.values()]) {
      if (ch?.open) ch.send({leave:true})
    }
    peer.destroy()
  }}
}
