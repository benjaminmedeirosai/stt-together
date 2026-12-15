// All durations are counts of 20 ms frames.
export class Gate {
  constructor(emit, pauseMs=360) {
    this.pauseFrames = Math.max(1,Math.round(pauseMs/20))
    this.emit = emit
    this.pre = []
    this.active = false
    this.silence = this.loud = this.frames = 0
  }
  push(frame, threshold) {
    let power = 0
    for (const x of frame) power += x * x
    const db = 10 * Math.log10(power / frame.length / 32768 ** 2 || 1e-10)
    if (db >= threshold) {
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
      if (++this.frames >= 750 || this.silence >= this.pauseFrames) this.finish()
    } else {
      this.pre.push(frame)
      if (this.pre.length > 7) this.pre.shift()
    }
    return db
  }
  finish() {
    if (this.active) this.emit('end')
    this.active = false
    this.frames = this.silence = this.loud = 0
    this.pre = []
  }
}

export function wav(frames) {
  const size = frames.reduce((n, f) => n + f.byteLength, 0)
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
export const levelHeight = db => Math.max(0,Math.min(100,100*(db+70)/70))
export function peakStyle(peak) {
  const db = 20 * Math.log10(peak)
  return {
    height: levelHeight(db),
    color: db >= -3 ? 'limit' : db >= -12 ? 'hot' : db > -70 ? 'signal' : ''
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
