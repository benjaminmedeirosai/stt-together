import {generate,publicID,sign,verify,nonce,digest,route,pairingCode,validRoom} from './room.js'

// Only inspect the selected path of this connection. Browsers may hide addresses.
export async function remotePath(pc) {
  if (!pc?.getStats) return {}
  try {
    const stats=await pc.getStats()
    const entries=[...stats.values()]
    const transport=entries.find(x=>x.type==='transport' && x.selectedCandidatePairId)
    const path=stats.get(transport?.selectedCandidatePairId) ||
      entries.find(x=>x.type==='candidate-pair' && x.nominated && x.state==='succeeded')
    const candidate=stats.get(path?.remoteCandidateId)
    const address=candidate?.address || candidate?.ip
    return {address:address || 'Unavailable',transport:[candidate?.protocol,candidate?.candidateType].filter(Boolean).join(' · ')}
  } catch { return {} }
}

const clean=value=>value.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,'').trim()
export async function hostRoom({audio,network,state,onConversation,rosterChanged,beforeSwitch},settings,report) {
  const pair=settings.privateKey ? {
    privateKey:await crypto.subtle.importKey('jwk',settings.privateKey,{name:'ECDSA',namedCurve:'P-256'},true,['sign']),
    publicKey:await crypto.subtle.importKey('jwk',{kty:'EC',crv:'P-256',x:settings.privateKey.x,y:settings.privateKey.y},
      {name:'ECDSA',namedCurve:'P-256'},true,['verify'])
  } : await generate(true)
  const hostKey=await publicID(pair)
  const room=validRoom(settings.room)?settings.room:nonce().slice(0,8)
  const owner=route(room)
  const rejected=new Map((settings.rejected||[]).map(d=>[d.key,d]))
  let lastEvent='Starting room'
  const event=message=>{lastEvent=new Date().toLocaleTimeString()+' · '+message}
  const trusted=new Map(settings.trusted.map(d=>[d.key,d]))
  const connections=new Map()
  let peer,timer,closed=false,status='Connecting',color=0,conversation
  const roomId=nonce()
  const list=()=>[...connections.values()]
  const active=()=>list().filter(c=>c.phase==='active')
  const record=c=>({key:c.key,name:c.name,details:c.details,address:c.address||'Unavailable',transport:c.transport||'',seen:c.seen})
  const info=c=>({...record(c),id:c.id,code:c.code,mic:c.mic})
  function notify(){
    report({room,status,lastEvent,negotiating:list().filter(c=>!['active','pending'].includes(c.phase)).length,
      rejected:[...rejected.values()],trusted:[...trusted.values()],connected:active().map(info),
      pending:list().filter(c=>c.phase==='pending').map(info)})
  }
  report({room,privateKey:await crypto.subtle.exportKey('jwk',pair.privateKey)})
  function announce(){
    const members=active().map(({id,name,mic,color})=>({id,name,mic,color}))
    const roster={roomName:'Together',members,conversation}
    for (const c of active()) c.ch.send({roster})
    rosterChanged({...roster,owner,id:owner,chosen:owner})
    state({count:members.length,ready:true,apple:true,local:true})
    notify()
  }
  function drop(c,deny=false,blocked=false){
    if (connections.get(c.id)!==c) return
    connections.delete(c.id)
    if (deny && c.ch.open) c.ch.send({denied:true,blocked})
    if (c.phase==='active') {
      audio(c.id,'mute')
      announce()
    } else notify()
    if (deny) setTimeout(()=>c.ch.close(),300)
    else c.ch.close()
  }
  function admit(c){
    event(c.name+' admitted')
    c.ch.send({grant:trusted.get(c.key).grant})
    c.phase='active'
    c.color=1+color++%7
    announce()
  }
  function incoming(ch){
    if (ch.label!=='together-v2' || !/^[a-f0-9]{32}$/.test(ch.peer) || connections.has(ch.peer) || connections.size>=32) return ch.close()
    const c={id:ch.peer,ch,phase:'hello',last:Date.now(),mic:false}
    connections.set(c.id,c)
    event('Incoming WebRTC connection')
    notify()
    const current=()=>connections.get(c.id)===c
    ch.on('close',()=>{if(current()){event(c.name?c.name+' disconnected':'Channel closed before verification');drop(c)}})
    ch.on('error',()=>{if(current()){event('WebRTC channel error');drop(c)}})
    ch.on('data',async msg=>{
      if (!current()) return
      c.last=Date.now()
      try {
        if (c.phase==='hello') {
          if (typeof msg?.hello!=='string' || !/^[a-f0-9]{32}$/.test(msg.hello)) return drop(c)
          c.phase='signing'
          const challenge=nonce()
          c.transcript=['together-v2',room,hostKey,c.id,msg.hello,challenge]
          const proof=await sign(pair.privateKey,c.transcript)
          if (!current()) return
          c.phase='proof'
          return ch.send({hostKey,challenge,proof})
        }
        if (c.phase==='proof') {
          c.phase='checking'
          const {key,name,proof,details,credential}=msg
          if (typeof name!=='string' || !clean(name) || name.length>30 ||
              !Array.isArray(details) || details.length!==6 || details.some(v=>typeof v!=='string'||v.length>300) ||
              typeof credential!=='string' || credential.length>32 ||
              !await verify(key,[...c.transcript,key,name,details,credential],proof)) {
            event('Invalid browser signature or device details')
            return drop(c,true)
          }
          const code=await pairingCode(proof),speakerId=(await digest(key)).slice(0,32)
          const path=await remotePath(ch.peerConnection)
          if (!current()) return
          Object.assign(c,{key,name:clean(name),code,seen:Date.now(),speakerId,details:details.map(clean),...path,phase:'pending'})
          if (rejected.has(key)) {
            event('Rejected browser tried to reconnect')
            return drop(c,true,true)
          }
          const previous=trusted.get(key)
          if (previous && (!previous.grant || previous.grant===credential)) {
            trusted.set(key,{...record(c),grant:previous.grant||nonce()})
            admit(c)
          } else {
            event(c.name+' awaiting approval')
            ch.send({pending:true})
            notify()
          }
          return
        }
        if (msg?.ping) return ch.send({pong:true})
        if (c.phase!=='active') return
        if (msg?.profile) {
          const {name,mic}=msg.profile
          if (typeof name==='string' && clean(name)) c.name=clean(name).slice(0,30)
          c.mic=mic===true
          return announce()
        }
        if (msg==='mute' || (msg instanceof ArrayBuffer && [642,644].includes(msg.byteLength)))
          audio(c.id,msg,c.color,c.name,comparison=>{if(current()) ch.send({comparison})},c.speakerId)
      } catch (error) {
        if (c.phase==='active') report({error:'Audio processing failed. '+error.message})
        drop(c,true)
      }
    })
  }
  function connect(){
    const p=peer=new Peer(owner,{secure:true})
    p.on('connection',ch=>p===peer?incoming(ch):ch.close())
    p.on('open',()=>{if (p===peer) {status='Online';event('Room registered with PeerJS');network('');notify()}})
    function retry(message){
      if (closed || p!==peer) return
      peer=null
      status=message
      event(message)
      for (const c of list()) drop(c)
      p.destroy()
      notify()
      timer=setTimeout(connect,5000)
    }
    p.on('disconnected',()=>retry('Reconnecting'))
    p.on('error',e=>{
      if (['webrtc','peer-unavailable'].includes(e.type)) {event('WebRTC failed · '+e.type);notify();return}
      retry(e.type==='unavailable-id'?'Room busy':'Signaling offline')
    })
  }
  const watchdog=setInterval(()=>{
    for (const c of list()) if (Date.now()-c.last>30000) {event('Connection timed out · '+c.phase);drop(c)}
  },5000)
  function newConversation(){
    if (conversation) beforeSwitch()
    const number=(conversation?.number||0)+1
    conversation={number,id:nonce(),roomId,name:'Conversation '+number,startedAt:Date.now()}
    onConversation(conversation,true)
    announce()
  }
  function command(action,id){
    const c=connections.get(id)
    if (action==='approve' && c?.phase==='pending') {
      trusted.set(c.key,{...record(c),grant:nonce()})
      admit(c)
    } else if (action==='reject' && c?.phase==='pending') {
      event(c.name+' rejected')
      trusted.delete(c.key)
      rejected.set(c.key,record(c))
      for (const entry of list()) if (entry.key===c.key) drop(entry,true,true)
    } else if (action==='undo') {
      rejected.delete(id)
      event('Rejection removed · approval required on next visit')
      notify()
    } else if (action==='disconnect' && c) {event(c.name+' disconnected');drop(c,true)}
    else if (action==='revoke') {
      event('Browser approval revoked')
      trusted.delete(id)
      for (const entry of list()) if (entry.key===id) drop(entry,true)
      notify()
    } else if (action==='conversation') newConversation()
  }
  setTimeout(()=>{if(!closed){newConversation();connect()}},0)
  return {room,command,publish(caption){
    if (caption.conversation===conversation?.id) for (const c of active()) c.ch.send({caption})
  },close(){
    closed=true
    clearTimeout(timer)
    clearInterval(watchdog)
    for (const c of list()) drop(c)
    peer?.destroy()
  }}
}
