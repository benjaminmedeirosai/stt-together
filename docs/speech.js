import {Gate} from './gate.js?v=9d5716ad2c60'

export async function postAudio(path, blob, headers={},signal) {
  const response = await fetch(path,{method:'POST',body:blob,signal,headers:{'X-Together':'audio',...headers}})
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
  constructor(show, timed=false) { this.show = show; this.timed=timed }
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
      const {text,trace,ranges} = await postAudio(this.path,block,{'X-Offset':String(this.offset),'X-Final':final?'1':'0',
        'X-Word-Times':'1'})
      this.requests.push({sentMs:Math.round(sentMs),roundTripMs:Math.round(performance.now()-this.started-sentMs),
        startMs:this.offset/32,endMs:(this.offset+block.size)/32,final})
      if (trace) this.trace = trace
      this.offset += block.size
      if (text && this.firstMs===null) this.firstMs = Math.round(performance.now()-this.started)
      if (!final && text && this.text!==text) {
        if (this.timed) this.show(text,ranges)
        else this.show(text)
      }
      this.ranges=ranges
      this.text = text
    }).catch(()=>{ this.failed = true })
  }
  async finish(blob) {
    this.flush(true)
    await this.chain
    if (this.failed) {
      const result = await postAudio('transcribe',blob,{'X-Word-Times':'1'})
      this.text = result.text
      this.ranges = result.ranges
      this.processMs = result.processMs
    }
    return {transcript:this.text,firstMs:this.firstMs,fallback:!!this.failed,
      ...(this.timed ? {ranges:this.ranges} : {}),
      finalMs:Math.round(performance.now()-this.started),processMs:this.processMs,
      trace:{...this.trace,requests:this.requests,ranges:this.ranges}}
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

// Both streams report times relative to their own clip. Put them on the
// microphone frame clock before matching repeated words or locating gaps.
function captionWords(part) {
  const words=part.text.match(/\S+/g) || []
  return words.map((word,index)=>{
    const range=part.ranges?.length===words.length && part.ranges[index]
    const time=range?.length===2 ? part.offset+(range[0]+range[1])/2 : null
    return {word,index,time,key:part.key,info:part.estimates?.[index],
      normalized:word.toLowerCase().replace(/[^\p{L}\p{N}]/gu,'')}
  })
}

// Match in reading order, preferring the nearest occurrence on the audio
// clock. Insert only unmatched words, never replacing the shared caption.
export function backgroundInsertions(pass,turns) {
  const extra=captionWords(pass)
  const main=turns.flatMap(captionWords)
  const score=[new Float32Array(main.length+1)]
  function weight(a,b) {
    if (!a.normalized || a.normalized!==b.normalized) return 0
    if (a.time==null || b.time==null) return 1
    const delta=Math.abs(a.time-b.time)
    return delta>1500 ? 0 : 2-delta/1500
  }
  for (const a of extra) {
    const prev=score.at(-1), row=new Float32Array(prev.length)
    main.forEach((b,j)=>row[j+1]=Math.max(prev[j+1],row[j],prev[j]+weight(a,b)))
    score.push(row)
  }
  const anchors=new Map()
  for (let i=extra.length,j=main.length;i && j;) {
    if (score[i][j]===score[i][j-1]) j--
    else if (score[i][j]===score[i-1][j]) i--
    else anchors.set(--i,--j)
  }
  const insertions=[]
  const upcoming=[...anchors.values()]
  let slot=0
  for (const [i,a] of extra.entries()) {
    if (anchors.has(i)) { slot=upcoming.pop()+1; continue }
    const limit=upcoming.at(-1) ?? main.length
    if (a.time!=null) {
      while (slot<limit && main[slot].time!=null && main[slot].time<a.time) slot++
    } else if (!anchors.size) slot=main.length
    // A timestamp can drift past the next matching word.
    slot=Math.min(slot,limit)
    const before=main[slot],after=main[slot-1]
    const append=after && (!before || (after.key!==before.key &&
      (a.time==null || a.time<(after.time+before.time)/2)))
    const target=append?after:before
    insertions.push({...a,key:target?.key ?? turns.at(-1)?.key,index:target?target.index+Number(!!append):0})
  }
  return insertions
}
