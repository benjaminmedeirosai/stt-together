// Room codes route connections. Identity is negotiated inside the data channel.
const algorithm = {name:'ECDSA',namedCurve:'P-256'}
const signature = {name:'ECDSA',hash:'SHA-256'}
const bytes = value => new TextEncoder().encode(JSON.stringify(value))
export const hex = data => Array.from(new Uint8Array(data),n=>n.toString(16).padStart(2,'0')).join('')
const decode = value => Uint8Array.from(value.match(/../g),n=>parseInt(n,16))
export const nonce = () => hex(crypto.getRandomValues(new Uint8Array(16)))
export const validRoom = code => typeof code==='string' && /^[a-f0-9]{8}$/.test(code)
const validKey = code => typeof code==='string' && /^04[a-f0-9]{128}$/.test(code)
export const digest = async value => hex(await crypto.subtle.digest('SHA-256',bytes(value)))
export const route = code => 'together-v2-'+code
export const generate = (extractable=false) => crypto.subtle.generateKey(algorithm,extractable,['sign','verify'])
export const publicID = async pair => hex(await crypto.subtle.exportKey('raw',pair.publicKey))
export const sign = async (key,msg) => hex(await crypto.subtle.sign(signature,key,bytes(msg)))
export async function verify(id,msg,proof) {
  if (!validKey(id) || typeof proof!=='string' || !/^[a-f0-9]{128}$/.test(proof)) return false
  const key = await crypto.subtle.importKey('raw',decode(id),algorithm,false,['verify'])
  return crypto.subtle.verify(signature,key,decode(proof),bytes(msg))
}
export async function pairingCode(proof) {
  return String(parseInt((await digest(proof)).slice(0,12),16)%1000000).padStart(6,'0')
}

// Store the non-exportable private CryptoKey itself, never a bearer token.
async function device() {
  const candidate=await generate()
  return new Promise((resolve,reject)=>{
    const request=indexedDB.open('together.identity',1)
    request.onupgradeneeded=()=>request.result.createObjectStore('keys')
    request.onerror=()=>reject(request.error)
    request.onsuccess=()=>{
      const db=request.result
      const tx=db.transaction('keys','readwrite')
      const store=tx.objectStore('keys')
      const read=store.get('browser')
      read.onsuccess=()=>{
        if (read.result) return
        try { store.put(candidate,'browser') } catch { tx.abort() }
      }
      tx.oncomplete=()=>resolve(read.result || candidate)
      tx.onabort=()=>reject(tx.error)
      db.close()
    }
  })
}

const unsupported = 'WebRTC data channels are unavailable in this browser. Check browser restrictions or open this link in another browser.'
const blocked = 'WebRTC could not connect. A network or VPN may be blocking it. Try another network or mobile data, and check that the host is online.'
const signaling = 'Cannot reach the room signaling service. Check your internet connection and try again.'
export function checkWebRTC(Connection = globalThis.RTCPeerConnection) {
  let pc
  try {
    pc=new Connection()
    pc.createDataChannel('check').close()
    return ''
  } catch { return unsupported }
  finally { pc?.close() }
}

function browserDetails(temporary) {
  const nav=globalThis.navigator || {}
  const ua=nav.userAgent || ''
  const tablet=/iPad|Tablet/i.test(ua) || (/Macintosh/.test(ua) && nav.maxTouchPoints>1) ||
    (/Android/.test(ua) && !/Mobile/.test(ua))
  const type=tablet?'Tablet':/Mobile|iPhone|Android/.test(ua)?'Phone':'Desktop'
  const browser=ua.match(/(?:EdgA?|EdgiOS|OPR|Firefox|FxiOS|CriOS)\/[\d.]+/)?.[0] ||
    ua.match(/Chrome\/[\d.]+/)?.[0] || (ua.includes('Safari')?'Safari '+(ua.match(/Version\/([\d.]+)/)?.[1]||''):'Unknown')
  const platform=tablet && /Macintosh/.test(ua)?'iPadOS':nav.userAgentData?.platform || nav.platform || 'Unknown'
  return [type,platform,browser,nav.language,ua,temporary?'Temporary':'Persistent'].map(x=>String(x||'').slice(0,300))
}

export async function createRoom({invite:room,issue,approval=()=>{},diagnostics=()=>{},caption,comparison,state,network,beforeSwitch,onConversation,profile,rosterChanged},loadDevice=device) {
  if (!validRoom(room)) throw Error('Open the full room link from Together for Mac.')
  const owner=route(room)
  const pinName='together.host.'+room
  let pinned=''
  try { pinned=globalThis.localStorage?.getItem(pinName)||'' } catch {}
  let step=1
  const progress=(n,message='')=>{step=n;diagnostics(n,message)}
  let temporary=false
  const keys=await loadDevice().catch(()=>{temporary=true;return generate()})
  const key=await publicID(keys)
  let peer,channel,timer,conversation,ready=false,ended=false,attempt=0
  function reset() {
    approval(null)
    clearTimeout(timer)
    const old=peer
    peer=channel=null
    ready=false
    old?.destroy()
    rosterChanged({roomName:'Together',members:[],owner,id:null,chosen:owner})
    state({count:0,ready:false,ended})
  }
  function retry(message) {
    if (ended) return
    progress(step,message)
    reset()
    issue(message)
    network('Reconnecting…')
    timer=setTimeout(connect,Math.min(12000,1500*2**Math.min(attempt++,3)))
  }
  function halt(message) {
    ended=true
    progress(step,message)
    reset()
    issue(message)
    network('Reload the page to try again.')
  }
  function connect() {
    if (ended) return
    progress(1)
    const id=nonce()
    const session=peer=new Peer(id,{secure:true})
    const current=()=>peer===session && !ended
    let phase='signaling',last=Date.now(),hostKey,code
    const watch=()=>{
      if (!current()) return
      if (Date.now()-last>16000) return retry(phase==='signaling'?signaling:
        phase==='connecting'?blocked:'The Mac stopped responding. Check that Together is running.')
      if ((phase==='waiting' || ready) && channel?.open) channel.send({ping:true})
      timer=setTimeout(watch,3000)
    }
    watch()
    session.on('connection',ch=>ch.close())
    session.on('error',e=>{
      if (!current()) return
      if (e.type==='browser-incompatible') return halt(unsupported)
      if (e.type==='peer-unavailable') return retry('Waiting for the host. Check the invite and make sure Together is running on the Mac.')
      if (e.type==='webrtc') {progress(3);return retry(blocked)}
      if (!ready) retry(signaling)
    })
    session.on('disconnected',()=>{
      if (!current() || session.destroyed) return
      diagnostics(1,signaling)
      session.reconnect()
    })
    session.on('open',()=>{
      if (!current()) return
      if (channel) return progress(step)
      progress(2)
      phase='connecting'
      last=Date.now()
      const ch=channel=session.connect(owner,{label:'together-v2',reliable:true,serialization:'binary'})
      if (!ch) return retry(signaling)
      const lost=()=>{if (current()) retry(phase==='connecting'?blocked:'Connection to the Mac lost.')}
      ch.on('close',lost)
      ch.on('error',lost)
      ch.peerConnection?.addEventListener('signalingstatechange',()=>{
        if (current() && phase==='connecting' && ch.peerConnection?.remoteDescription) progress(3)
      })
      const hello=nonce()
      ch.on('open',()=>{
        if (!current()) return
        last=Date.now()
        progress(4)
        phase='verifying'
        issue('')
        network('Verifying host…')
        ch.send({hello})
      })
      ch.on('data',async msg=>{
        if (!current()) return
        last=Date.now()
        if (phase==='verifying') {
          phase='signing'
          try {
            hostKey=msg.hostKey
            if (pinned && hostKey!==pinned) return halt('The host key changed for this room. Check the room code with the Mac owner.')
            const transcript=['together-v2',room,hostKey,id,hello,msg.challenge]
            if (!await verify(hostKey,transcript,msg.proof)) throw Error()
            let credential=''
            try { credential=localStorage.getItem('together.grant.'+hostKey)||'' } catch { temporary=true }
            const details=browserDetails(temporary)
            const proof=await sign(keys.privateKey,[...transcript,key,profile,details,credential])
            code=await pairingCode(proof)
            if (!current()) return
            progress(5)
            phase='waiting'
            ch.send({key,name:profile,proof,details,credential})
            network('Checking device approval…')
          } catch { if (current()) halt('Could not verify this host. Ask for a fresh room link.') }
          return
        }
        if (phase!=='waiting' && phase!=='admitted' && !ready) return
        if (msg?.denied) return halt(msg.blocked?'This browser was rejected. Ask the host to undo the rejection, then reload.':'The host declined or ended this connection.')
        if (phase==='waiting' && msg?.pending) {
          network('Waiting for approval')
          approval({code,room,temporary})
          return
        }
        if (phase==='waiting' && typeof msg?.grant==='string' && /^[0-9a-f]{32}$/.test(msg.grant)) {
          pinned=hostKey
          try {
            localStorage.setItem(pinName,hostKey)
            if (!temporary) localStorage.setItem('together.grant.'+hostKey,msg.grant)
          } catch { temporary=true }
          phase='admitted'
          return
        }
        if (phase==='waiting') return
        if (msg?.roster) {
          const {members,conversation:next,roomName}=msg.roster
          if (!members.some(m=>m.id===id)) return
          const switched=next.id!==conversation?.id
          if (conversation && switched) beforeSwitch()
          if (switched || conversation.name!==next.name) onConversation(next,switched)
          conversation=next
          if (!ready) {
            approval(null)
            progress(6)
          }
          phase='active'
          ready=true
          attempt=0
          issue('')
          network(temporary?'Approval lasts for this visit only. Browser storage is unavailable.':'')
          rosterChanged({roomName,members,owner,id,chosen:owner})
          state({count:members.length,ready:true,apple:true,continuous:true,comparison:true})
        } else if (ready && msg?.caption?.conversation===conversation.id) caption(msg.caption)
        else if (ready && msg?.comparison) comparison(msg.comparison)
      })
    })
  }
  connect()
  return {room,identity(name,mic){profile=name;if (ready) channel.send({profile:{name,mic}})},
    send(data){if (ready && channel.open) channel.send(data instanceof Int16Array?data.buffer:data)},
    close(){ended=true;reset()}}
}
