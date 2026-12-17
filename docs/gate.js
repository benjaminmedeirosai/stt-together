export function frameLevel(frame) {
  let power = 0
  for (const x of frame) power += x * x
  return 10 * Math.log10(power / frame.length / 32768 ** 2 || 1e-10)
}
// All durations are counts of 20 ms frames.
export class Gate {
  constructor(emit, pauseMs=360, maxFrames=750, leadFrames=7, releaseDb=0) {
    this.leadFrames=leadFrames
    this.releaseDb=releaseDb
    this.maxFrames=maxFrames
    this.pauseFrames = Math.max(1,Math.round(pauseMs/20))
    this.emit = emit
    this.pre = []
    this.active = false
    this.silence = this.loud = this.frames = 0
  }
  push(frame, threshold) {
    const db = frameLevel(frame)
    this.pushLevel(frame,db,threshold)
    return db
  }
  pushLevel(frame,db,threshold) {
    if (db >= threshold - (this.active ? this.releaseDb : 0)) {
      if (this.silence >= 6) this.loud = 0
      this.silence = 0
      this.loud++
    } else {
      this.silence++
      if (!this.active) this.loud = 0
    }
    if (!this.active && this.loud >= 3) {
      this.active = true
      this.emit('start')
      this.pre.forEach(f => this.emit(f))
      this.pre = []
    }
    if (this.active) {
      if (!this.silence && (this.loud - 3) % 18 === 0) this.emit('word')
      this.emit(frame)
      if (++this.frames >= this.maxFrames || this.silence >= this.pauseFrames) this.finish()
    } else {
      this.pre.push(frame)
      if (this.pre.length > this.leadFrames) this.pre.shift()
    }
  }
  finish() {
    if (this.active) this.emit('end')
    this.active = false
    this.frames = this.silence = this.loud = 0
    this.pre = []
  }
}

// Leave room for pre-roll under the 60-second Apple Speech session limit.
export const liveGate = emit => new Gate(emit,2000,2750,25,5)

// Replay measured 20 ms levels through the live gate at every integer setting.
// Include preceding context and the opening lead-in, without reprocessing PCM.
export function gateEstimates(frames,ranges) {
  if (!ranges?.length) return []
  const spans=ranges.map(([start,end])=>{
    if (!(start>=0 && end>start)) return null
    const a=Math.floor(start/20), b=Math.min(frames.length,Math.ceil(end/20))
    if (b<=a) return null
    const part=frames.slice(a,b)
    const thresholds=part.map(f=>f.threshold)
    return {a,b,low:Math.min(...thresholds),high:Math.max(...thresholds),
      covered:part.filter(f=>f.covered).length,peak:Math.round(Math.max(...part.map(f=>f.db)))}
  })
  const pending=spans.filter(s=>s && s.covered<s.b-s.a)
  for (let db=0;db>=-70 && pending.length;db--) {
    const passed=new Uint8Array(frames.length)
    const gate=liveGate(index=>{ if (typeof index==='number') passed[index]=1 })
    frames.forEach((frame,index)=>gate.pushLevel(index,frame.db,db))
    for (let i=pending.length-1;i>=0;i--) {
      const s=pending[i]
      if (db>=s.high || passed.subarray(s.a,s.b).includes(0)) continue
      s.suggest=db
      pending.splice(i,1)
    }
  }
  return spans
}

export function wav(frames) {
  const size = frames.reduce((n, f) => n + (f.byteLength ?? f.size), 0)
  const header = new ArrayBuffer(44)
  const view = new DataView(header)
  const tag = (at, s) => [...s].forEach((c,i) => view.setUint8(at+i,c.charCodeAt(0)))
  tag(0,'RIFF')
  tag(8,'WAVEfmt ')
  tag(36,'data')
  for (const [at, value] of [[4,size+36],[16,16],[24,16000],[28,32000],[40,size]]) view.setUint32(at,value,true)
  for (const [at, value] of [[20,1],[22,1],[32,2],[34,16]]) view.setUint16(at,value,true)
  return new Blob([header,...frames], {type:'audio/wav'})
}

// 75 × 40 ms = 3 seconds. Each peak covers two full-rate 20 ms frames.
export const levelHeight = (db,ceiling=0,floor=-70) => Math.max(0,Math.min(100,100*(db-floor)/(ceiling-floor)))
export function peakStyle(peak,ceiling=0,floor=-70) {
  const db = 20 * Math.log10(peak)
  return {
    height: levelHeight(db,ceiling,floor),
    color: db >= -3 ? 'limit' : db >= -12 ? 'hot' : db > floor ? 'signal' : ''
  }
}
export class PeakHistory {
  bars = Array(75).fill(0)
  get recent() { return Math.max(...this.bars.slice(-25)) }
  frames = 0
  peak = 0
  push(value) {
    this.peak = Math.max(this.peak, value)
    if (++this.frames < 2) return false
    this.flush()
    return true
  }
  flush() {
    if (!this.frames) return
    this.bars.shift()
    this.bars.push(this.peak)
    this.frames = this.peak = 0
  }
}
