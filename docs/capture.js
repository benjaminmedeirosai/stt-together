// Average input samples into 20 ms, mono 16 kHz PCM frames.
class Capture extends AudioWorkletProcessor {
  frame = new Int16Array(320)
  index = 0
  sum = 0
  count = 0
  phase = 0
  peak = 0
  process(inputs) {
    for (const x of inputs[0][0] || []) {
      this.peak = Math.max(this.peak, Math.abs(x))
      this.sum += x
      this.count++
      this.phase += 16000
      if (this.phase < sampleRate) continue
      this.phase -= sampleRate
      this.frame[this.index++] = Math.round(32767 * Math.max(-1, Math.min(1, this.sum / this.count)))
      this.sum = this.count = 0
      if (this.index === 320) {
        this.port.postMessage({frame:this.frame, peak:this.peak})
        this.peak = 0
        this.index = 0
      }
    }
    return true
  }
}
registerProcessor('capture', Capture)
