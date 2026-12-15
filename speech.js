import {Gate, wav} from './gate.js'

export async function postAudio(path, blob, headers={}) {
  const response = await fetch(path,{method:'POST',body:blob,headers:{'X-Together':'audio',...headers}})
  if (!response.ok) throw Error('Audio request failed')
  return response.json()
}

// A single ordered sequence of small PCM writes. No prefix is ever retransmitted.
export class LiveSpeech {
  path = 'stream/'+crypto.randomUUID()
  offset = 0
  pending = []
  requests = []
  chain = Promise.resolve()
  started = performance.now()
  firstMs = null
  text = ''
  constructor(show) { this.show = show }
  push(frame) {
    this.pending.push(frame)
    if (this.pending.length===8) this.flush(false)
  }
  flush(final) {
    const block = new Blob(this.pending)
    this.pending = []
    this.chain = this.chain.then(async()=>{
      if (this.failed) return
      const sentMs = performance.now()-this.started
      const {text,trace} = await postAudio(this.path,block,{'X-Offset':String(this.offset),'X-Final':final?'1':'0'})
      this.requests.push({sentMs:Math.round(sentMs),roundTripMs:Math.round(performance.now()-this.started-sentMs),
        startMs:this.offset/32,endMs:(this.offset+block.size)/32,final})
      if (trace) this.trace = trace
      this.offset += block.size
      if (text && this.firstMs===null) this.firstMs = Math.round(performance.now()-this.started)
      if (!final && text && this.text!==text) this.show(text)
      this.text = text
    }).catch(()=>{ this.failed = true })
  }
  async finish(blob) {
    this.flush(true)
    await this.chain
    if (this.failed) {
      const result = await postAudio('transcribe',blob)
      this.text = result.text
      this.processMs = result.processMs
    }
    return {transcript:this.text,firstMs:this.firstMs,fallback:!!this.failed,
      finalMs:Math.round(performance.now()-this.started),processMs:this.processMs,
      trace:{...this.trace,requests:this.requests}}
  }
}

export function wer(reference, text) {
  const words = s => s.toLowerCase().replace(/[’']/g,'').match(/[a-z0-9]+/g) || []
  const a=words(reference), b=words(text)
  if (!a.length) return null
  let row = Array.from({length:b.length+1},(_,i)=>i)
  for (const word of a) {
    const next = [row[0]+1]
    for (let j=0;j<b.length;j++)
      next.push(Math.min(next[j]+1,row[j+1]+1,row[j]+Number(word!==b[j])))
    row = next
  }
  return row[b.length]/a.length
}

export function score(reference, transcript) {
  const rate = wer(reference,transcript)
  return rate===null ? '' : ' · '+(100*rate).toFixed(1)+'% word error'
}

export function trim(frames, threshold, pauseMs) {
  const kept = []
  const gate = new Gate(frame=>{ if (typeof frame!=='string') kept.push(frame) },pauseMs)
  for (const frame of frames) gate.push(frame,threshold)
  gate.finish()
  return kept
}

export async function replay(blob, {mode,threshold,pauseMs,progress,signal}) {
  // App WAVs are canonical PCM16 mono with a 44-byte header.
  const pcm = new Int16Array(await blob.arrayBuffer(),44)
  let frames = []
  for(let i=0;i<pcm.length;i+=320) frames.push(pcm.subarray(i,i+320))
  const original = frames.length
  if (threshold!==null) frames = trim(frames,threshold,pauseMs)
  if (!frames.length) throw Error('No speech passed the gate.')
  const audio = wav(frames)
  const duration = (frames.length/50).toFixed(2)+' s of '+(original/50).toFixed(2)+' s'
  const started = performance.now()
  let text = '', firstMs = null
  if (mode==='live') {
    const stream = new LiveSpeech(partial=>progress(duration,partial))
    for (let i=0;i<frames.length;i+=8) {
      if (signal.aborted) break
      for (const frame of frames.slice(i,i+8)) stream.push(frame)
      await new Promise(resolve=>setTimeout(resolve,started+20*Math.min(i+8,frames.length)-performance.now()))
    }
    const result = await stream.finish(audio)
    if (result.fallback) throw Error('Streaming unavailable. Try full recording.')
    text = result.transcript
    firstMs = result.firstMs
  } else {
    const step = mode==='full' ? frames.length : 50
    for(let i=0;i<frames.length && !signal.aborted;i+=step) {
      const end = Math.min(i+step,frames.length)
      const start = mode==='window' ? Math.max(0,end-150) : mode==='chunks' ? i : 0
      const result = await postAudio('transcribe',wav(frames.slice(start,end)))
      text = mode==='chunks' ? (text+' '+result.text).trim() : result.text
      progress((start/50).toFixed(1)+'–'+(end/50).toFixed(1)+' s · Mac '+result.processMs+' ms',result.text)
    }
  }
  return {text,duration,firstMs,audio,partial:mode==='window' && frames.length>150}
}

// Static providers have no filesystem bridge. Keep their clips in this browser.
export async function localClips(action, item) {
  const db = await new Promise((resolve,reject)=>{
    const open = indexedDB.open('stt-together-recordings',1)
    open.onupgradeneeded = ()=>open.result.createObjectStore('takes',{keyPath:'id'})
    open.onsuccess = ()=>resolve(open.result)
    open.onerror = ()=>reject(open.error)
  })
  try {
    return await new Promise((resolve,reject)=>{
      const tx = db.transaction('takes',action==='list'?'readonly':'readwrite')
      const store = tx.objectStore('takes')
      let request
      if (action==='save') request = store.put(item)
      if (action==='list') request = store.getAll()
      if (action==='delete') request = store.delete(item.id)
      if (action==='reference') {
        request = store.get(item.id)
        request.onsuccess = ()=>{
          if (!request.result) return tx.abort()
          store.put({...request.result,sentence:item.sentence})
        }
      }
      tx.oncomplete = ()=>resolve(request.result)
      tx.onabort = ()=>reject(tx.error)
    })
  } finally { db.close() }
}
