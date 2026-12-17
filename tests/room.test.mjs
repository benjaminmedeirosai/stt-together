import {test} from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {checkWebRTC,createRoom,generate,publicID,sign,verify,route,validRoom} from '../docs/room.js'
import {readFile} from 'node:fs/promises'

// Production serves host.js privately next to room.js.
const source=(await readFile(new URL('../companion/host.js',import.meta.url),'utf8')).replace("'./room.js'",JSON.stringify(new URL('../docs/room.js',import.meta.url)))
const {hostRoom,remotePath}=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'))
const noop=()=>{}
const wait=async check=>{
  for (let i=0;i<150;i++) {
    if (check()) return
    await new Promise(resolve=>setTimeout(resolve,10))
  }
  assert.fail('Timed out waiting for '+check)
}

test('preflight releases probe and catches unavailable WebRTC',()=>{
  assert.match(checkWebRTC(null),/unavailable/)
  let closed=0
  class Restricted {
    createDataChannel(){throw Error()}
    close(){closed++}
  }
  assert.match(checkWebRTC(Restricted),/unavailable/)
  assert.equal(checkWebRTC(class extends Restricted {
    createDataChannel(){return {close:noop}}
  }),'')
  assert.equal(closed,2)
})

test('signed challenges cannot be replayed across connections or identities',async()=>{
  const keys=await generate()
  const key=await publicID(keys)
  const proof=await sign(keys.privateKey,['first'])
  assert.equal(await verify(key,['first'],proof),true)
  assert.equal(await verify(key,['second'],proof),false)
  assert.equal(await verify(await publicID(await generate()),['first'],proof),false)
  assert.equal(keys.privateKey.extractable,false)
})

test('unavailable host and stalled data channel have distinct warnings',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date']})
  let peer,warning
  globalThis.Peer=class extends EventEmitter{
    constructor(){super();peer=this}
    destroy(){}
    connect(){return new EventEmitter()}
  }
  t.after(()=>delete globalThis.Peer)
  const client=await createRoom({invite:'6919963c',issue:m=>warning=m,network:noop,rosterChanged:noop,state:noop},generate)
  peer.emit('error',{type:'peer-unavailable'})
  assert.match(warning,/Waiting for the host/)
  t.mock.timers.tick(1500)
  peer.emit('open')
  for(let i=0;i<6;i++) t.mock.timers.tick(3000)
  assert.match(warning,/blocking/)
  client.close()
})

test('host gates both directions, remembers approved device and revokes active sessions',async t=>{
  const storage=new Map()
  const descriptor=Object.getOwnPropertyDescriptor(globalThis,'localStorage')
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    getItem:key=>storage.get(key),setItem:(key,value)=>storage.set(key,value)
  }})
  t.after(()=>{if (descriptor) Object.defineProperty(globalThis,'localStorage',descriptor);else delete globalThis.localStorage})
  let pending,stage
  const peers=new Map()
  let sender,snapshot,warning,client,voice=0,captions=0,conversation,privateKey
  globalThis.Peer=class extends EventEmitter{
    constructor(id){super();this.id=id;peers.set(id,this);setTimeout(()=>this.emit('open'),0)}
    destroy(){peers.delete(this.id);this.ch?.close()}
    connect(id,{label}){
      const channel=peer=>Object.assign(new EventEmitter(),{open:true,peer,label})
      const a=sender=this.ch=channel(id),b=channel(this.id)
      a.send=m=>queueMicrotask(()=>b.emit('data',m))
      b.send=m=>queueMicrotask(()=>a.emit('data',m))
      a.close=b.close=()=>{
        if (!a.open) return
        a.open=b.open=false
        a.emit('close');b.emit('close')
      }
      peers.get(id).emit('connection',b)
      queueMicrotask(()=>a.emit('open'))
      return a
    }
  }
  const callbacks={approval:v=>pending=v,diagnostics:n=>stage=n,audio:(_,data)=>{if(data instanceof ArrayBuffer) voice++},state:noop,rosterChanged:noop,network:noop,
    onConversation:c=>conversation=c,beforeSwitch:noop,profile:'Test',issue:m=>warning=m,caption:()=>captions++}
  const report=data=>{if(data.privateKey) privateKey=data.privateKey;else snapshot=data}
  const host=await hostRoom(callbacks,{trusted:[]},report)
  t.after(()=>{client?.close();host.close();delete globalThis.Peer})
  const keys=await generate()
  const join=()=>createRoom({...callbacks,invite:host.room},async()=>keys)
  assert.ok(validRoom(host.room))
  assert.equal(host.room.length,8)
  assert.equal(validRoom(await publicID(keys)),false)
  const id=route(host.room)
  await wait(()=>peers.has(id))
  client=await join()
  await wait(()=>snapshot.pending.length===1)
  const request=snapshot.pending[0]
  assert.equal(pending.code,request.code)
  assert.equal(pending.room,host.room)
  assert.equal(stage,5)
  assert.equal(request.details.length,6)
  assert.equal(storage.size,0)
  const packet=new Int16Array(322)
  sender.send(packet.buffer)
  host.publish({conversation:conversation.id,text:'private'})
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(voice+captions,0)
  host.command('approve',request.id)
  await wait(()=>stage===6)
  assert.equal(pending,null)
  assert.ok([...storage.values()].includes(snapshot.trusted[0].grant))
  client.send(packet)
  host.publish({conversation:conversation.id,text:'shared'})
  await wait(()=>voice===1 && captions===1)
  client.close()
  assert.equal(snapshot.connected.length,0)
  client=await join()
  await wait(()=>snapshot.connected.length===1)
  host.command('revoke',request.key)
  assert.equal(snapshot.trusted.length,0)
  assert.equal(snapshot.connected.length,0)
  await wait(()=>warning.includes('declined'))
  client.close()
  host.close()
  const restored=await hostRoom(callbacks,{privateKey,room:host.room,trusted:[]},report)
  assert.equal(restored.room,host.room)
  await wait(()=>peers.has(id))
  client=await join()
  await wait(()=>pending)
  restored.command('reject',snapshot.pending[0].id)
  await wait(()=>warning.includes('rejected'))
  assert.equal(pending,null)
  assert.equal(snapshot.rejected[0].key,request.key)
  assert.equal(snapshot.connected.length,0)
  restored.close()
  const next=await hostRoom(callbacks,{privateKey,trusted:[],rejected:snapshot.rejected},report)
  t.after(()=>next.close())
  await wait(()=>peers.has(route(next.room)))
  assert.notEqual(next.room,host.room)
  warning=''
  client=await createRoom({...callbacks,invite:next.room},async()=>keys)
  await wait(()=>warning.includes('rejected'))
  assert.equal(snapshot.pending.length,0)
  next.command('undo',request.key)
  assert.equal(snapshot.rejected.length,0)
  assert.equal(snapshot.trusted.length,0)
  client=await createRoom({...callbacks,invite:next.room},async()=>keys)
  await wait(()=>pending)
  next.command('approve',snapshot.pending[0].id)
  await wait(()=>stage===6)
  const credentialName=[...storage.keys()].find(k=>k.startsWith('together.grant.'))
  storage.set(credentialName,'0'.repeat(32))
  client.close()
  client=await createRoom({...callbacks,invite:next.room},async()=>keys)
  await wait(()=>pending)
  assert.equal(snapshot.connected.length,0)
  client.close()
  storage.set('together.host.'+next.room,'unexpected')
  client=await createRoom({...callbacks,invite:next.room},async()=>keys)
  await wait(()=>warning.includes('host key changed'))
  assert.equal(snapshot.connected.length,0)
})

test('WebRTC details use the selected path and tolerate hidden IP addresses',async()=>{
  const stats=new Map([
    ['t',{type:'transport',selectedCandidatePairId:'pair'}],
    ['pair',{type:'candidate-pair',remoteCandidateId:'remote'}],
    ['remote',{type:'remote-candidate',address:'192.0.2.4',protocol:'udp',candidateType:'relay'}]
  ])
  assert.deepEqual(await remotePath({getStats:async()=>stats}),{address:'192.0.2.4',transport:'udp · relay'})
  stats.delete('remote')
  assert.equal((await remotePath({getStats:async()=>stats})).address,'Unavailable')
  assert.deepEqual(await remotePath({getStats:async()=>{throw Error()}}),{})
})
