/**
 * AudioWorklet 处理器（运行在音频线程，保持极简）。
 *
 * 职责只有三件：排队、按需取、不够就补静音。所有"聪明的事"
 * （环形缓冲、水位判断、速率修正、重采样）都在主线程用可测试的
 * `AudioRingBuffer` / `StreamResampler` 完成，避免把逻辑藏在不可测试的 worklet 里。
 */
class ErgAudioProcessor extends AudioWorkletProcessor {
  constructor() {
    super()
    /** @type {Float32Array[]} 交错立体声块队列 */
    this.chunks = []
    this.offset = 0
    this.underruns = 0
    this.received = 0
    this.callbacks = 0
    this.played = 0
    this.paused = false
    this.maxQueuedFrames = 96000
    this.port.onmessage = (event) => {
      const data = event.data
      if (data?.type === 'push' && data.samples instanceof Float32Array) {
        // 暂停时也入队：恢复时先把预填水位放进队列再解除暂停，可避免恢复瞬间的 underrun 爆音
        this.chunks.push(data.samples)
        this.received += data.samples.length / 2
        // 兜底：队列上限（默认 2 秒）。若音频线程因设备问题长时间不消费，
        // 这里主动丢最旧的，避免内存无限增长（headless 环境下实测会涨到几秒）。
        const maxQueued = this.maxQueuedFrames || 96000
        let queued = this.available()
        if (queued > maxQueued) this.skip(queued - maxQueued)
      } else if (data?.type === 'reset') {
        this.chunks = []
        this.offset = 0
        this.received = 0
      } else if (data?.type === 'skip' && typeof data.frames === 'number') {
        // 延迟过大时只丢弃最旧的若干帧，避免整体 reset 造成的爆音/静音空洞
        this.skip(data.frames)
      } else if (data?.type === 'pause') {
        // 暂停：清空队列并停止计数，避免"暂停期间 underrun 一路飙升"
        this.paused = true
        this.chunks = []
        this.offset = 0
      } else if (data?.type === 'resume') {
        this.paused = false
        this.maxQueuedFrames = 96000
      }
    }
  }

  skip(frames) {
    let remaining = Math.max(0, Math.floor(frames))
    while (remaining > 0 && this.chunks.length > 0) {
      const chunk = this.chunks[0]
      const available = (chunk.length - this.offset) / 2
      if (available <= remaining) {
        remaining -= available
        this.chunks.shift()
        this.offset = 0
      } else {
        this.offset += remaining * 2
        remaining = 0
      }
    }
  }

  available() {
    let total = 0
    for (let i = 0; i < this.chunks.length; i += 1) {
      total += this.chunks[i].length / 2 - (i === 0 ? this.offset / 2 : 0)
    }
    return total
  }

  process(_inputs, outputs) {
    const output = outputs[0]
    if (!output || output.length === 0) return true
    const left = output[0]
    const right = output[1] ?? output[0]
    const frames = left.length

    if (this.paused) {
      left.fill(0)
      right.fill(0)
      return true
    }

    let written = 0
    while (written < frames && this.chunks.length > 0) {
      const chunk = this.chunks[0]
      const availableFrames = (chunk.length - this.offset) / 2
      const take = Math.min(availableFrames, frames - written)
      for (let i = 0; i < take; i += 1) {
        left[written + i] = chunk[this.offset + i * 2] ?? 0
        right[written + i] = chunk[this.offset + i * 2 + 1] ?? 0
      }
      written += take
      this.offset += take * 2
      if (this.offset >= chunk.length) {
        this.chunks.shift()
        this.offset = 0
      }
    }

    // played 必须统计"设备实际消费的帧数"（= frames），而不是"成功写入的帧数"（written）。
    // 只统计 written 时，欠载补的静音不被计入 → 主线程算出 produced-played 偏大 →
    // 误判队列过长 → 丢弃音频 → 更饿 → 死循环（实测表现为周期性咔哒声）。
    this.played += frames

    if (written < frames) {
      this.underruns += 1
      for (let i = written; i < frames; i += 1) {
        left[i] = 0
        right[i] = 0
      }
    }

    // 统计节流：每次 process 都 post 会产生 ~375 msg/s 的消息洪水，
    // 主线程来不及处理时会表现出"水位永远 0 / 欠载计数不更新"的假象。
    this.callbacks += 1
    if (this.callbacks % 8 === 0) {
      this.port.postMessage({
        type: 'stats',
        underruns: this.underruns,
        queuedFrames: this.available(),
        playedFrames: this.played,
      })
    }
    return true
  }
}

registerProcessor('erg-audio', ErgAudioProcessor)
