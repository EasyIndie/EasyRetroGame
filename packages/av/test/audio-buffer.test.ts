import { describe, expect, it } from 'vitest'
import {
  AudioRingBuffer,
  MAX_RATE_CORRECTION,
  StreamResampler,
  computeRateCorrection,
  int16ToFloat32,
  padWithSilence,
  queueControlRatio,
} from '../src/audio-buffer.ts'

function ramp(frames: number): Int16Array {
  const out = new Int16Array(frames * 2)
  for (let frame = 0; frame < frames; frame += 1) {
    out[frame * 2] = frame
    out[frame * 2 + 1] = frame + 1
  }
  return out
}

describe('AudioRingBuffer', () => {
  it('写入后可原样读出', () => {
    const ring = new AudioRingBuffer(100)
    ring.write(ramp(10))
    expect(ring.level).toBe(10)
    const out = new Int16Array(20)
    expect(ring.read(out, 10)).toBe(10)
    for (let frame = 0; frame < 10; frame += 1) {
      expect(out[frame * 2]).toBe(frame)
      expect(out[frame * 2 + 1]).toBe(frame + 1)
    }
    expect(ring.level).toBe(0)
  })

  it('水位不足时计一次 underrun，并只返回实际读到的帧数', () => {
    const ring = new AudioRingBuffer(100)
    ring.write(ramp(5))
    const out = new Int16Array(20)
    expect(ring.read(out, 10)).toBe(5)
    expect(ring.underruns).toBe(1)
  })

  it('溢出时丢最旧的帧（防止延迟无限增长），并记录次数', () => {
    const ring = new AudioRingBuffer(10)
    const dropped = ring.write(ramp(15))
    expect(dropped).toBe(5)
    expect(ring.overflows).toBe(5)
    expect(ring.level).toBe(10)
    const out = new Int16Array(20)
    ring.read(out, 10)
    // 保留下来的应是第 5..14 帧
    expect(out[0]).toBe(5)
    expect(out[18]).toBe(14)
  })

  it('环形回绕后顺序仍然正确', () => {
    const ring = new AudioRingBuffer(8)
    const sink = new Int16Array(12)
    ring.write(ramp(6))
    ring.read(sink, 6)
    ring.write(ramp(6)) // 写指针回绕到开头
    expect(ring.read(sink, 6)).toBe(6)
    expect(sink[0]).toBe(0)
    expect(sink[2]).toBe(1)
    expect(ring.level).toBe(0)
  })

  it('clear 归零', () => {
    const ring = new AudioRingBuffer(8)
    ring.write(ramp(4))
    ring.clear()
    expect(ring.level).toBe(0)
  })
})

describe('computeRateCorrection', () => {
  it('水位等于目标时不修正', () => {
    expect(computeRateCorrection(1000, 1000)).toBe(1)
  })

  it('队列偏高时减产（ratio < 1），偏低时增产（ratio > 1），幅度限制在 ±0.2%', () => {
    // 方向错误会导致队列越堆越高、周期性丢帧（v0.1 实际踩过的坑）
    expect(computeRateCorrection(2000, 1000)).toBeCloseTo(1 - MAX_RATE_CORRECTION, 9)
    expect(computeRateCorrection(0, 1000)).toBeCloseTo(1 + MAX_RATE_CORRECTION, 9)
    expect(computeRateCorrection(-500, 1000)).toBeCloseTo(1 + MAX_RATE_CORRECTION, 9)
  })

  it('queueControlRatio 在目标水位处为 1，偏离时单调收敛', () => {
    expect(queueControlRatio(1000, 1000)).toBe(1)
    expect(queueControlRatio(2000, 1000)).toBeLessThan(1)
    expect(queueControlRatio(500, 1000)).toBeGreaterThan(1)
    expect(queueControlRatio(999999, 1000)).toBeCloseTo(0.99, 9)
  })

  it('非法目标水位直接拒绝', () => {
    expect(() => computeRateCorrection(10, 0)).toThrow(RangeError)
  })
})

describe('StreamResampler', () => {
  it('ratio=1 时输出与输入等长且数值一致', () => {
    const input = ramp(8)
    const output = new StreamResampler().process(input, 1)
    expect(output.length).toBe(input.length)
    expect(Array.from(output)).toEqual(Array.from(input))
  })

  it('ratio=2 时输出帧数约为输入的两倍', () => {
    const input = ramp(100)
    const output = new StreamResampler().process(input, 2)
    expect(output.length / 2).toBeGreaterThanOrEqual(199)
    expect(output.length / 2).toBeLessThanOrEqual(202)
  })

  it('跨块保持相位（连续两块的总输出 ≈ 一次处理的输出）', () => {
    const oneShot = new StreamResampler().process(ramp(200), 1.002)
    const resampler = new StreamResampler()
    const first = resampler.process(ramp(100), 1.002)
    const second = resampler.process(ramp(100), 1.002)
    const chained = first.length + second.length
    expect(Math.abs(chained - oneShot.length)).toBeLessThanOrEqual(2)
  })

  it('输出不越界（int16 范围内）', () => {
    const input = new Int16Array([32000, -32000, 32000, -32000, 32767, -32768])
    const output = new StreamResampler().process(input, 1.5)
    for (const sample of output) {
      expect(sample).toBeGreaterThanOrEqual(-32768)
      expect(sample).toBeLessThanOrEqual(32767)
    }
  })

  it('空输入返回空输出（不产生相位漂移）', () => {
    const resampler = new StreamResampler()
    expect(resampler.process(new Int16Array(0), 1.1).length).toBe(0)
  })

  it('非法 ratio 直接拒绝', () => {
    expect(() => new StreamResampler().process(ramp(4), 0)).toThrow(RangeError)
  })
})

describe('int16ToFloat32', () => {
  it('按 1/32768 归一化并保持立体声交错顺序', () => {
    const out = int16ToFloat32(new Int16Array([32767, -32768, 0, 16384]))
    expect(out[0]).toBeCloseTo(32767 / 32768, 9)
    expect(out[1]).toBe(-1)
    expect(out[2]).toBe(0)
    expect(out[3]).toBe(0.5)
  })

  it('返回独立缓冲区（transfer 后不会伤害调用方的 scratch）', () => {
    const input = new Int16Array([1, 2, 3, 4])
    const out = int16ToFloat32(input)
    expect(out.buffer).not.toBe(input.buffer)
    // 模拟 transfer：detach 输出后输入仍然可读
    structuredClone(out.buffer, { transfer: [out.buffer] })
    expect(input[0]).toBe(1)
  })

  it('空输入返回空数组', () => {
    expect(int16ToFloat32(new Int16Array(0)).length).toBe(0)
  })
})

describe('AudioRingBuffer.drain', () => {
  it('一次性取出积压数据，并清空环形缓冲', () => {
    const ring = new AudioRingBuffer(16)
    ring.write(ramp(6))
    const drained = ring.drain(16)
    expect(drained.length).toBe(12)
    expect(drained[0]).toBe(0)
    expect(ring.level).toBe(0)
  })

  it('maxFrames 受限时只取一部分', () => {
    const ring = new AudioRingBuffer(16)
    ring.write(ramp(10))
    expect(ring.drain(4).length).toBe(8)
    expect(ring.level).toBe(6)
  })
})

describe('int16ToFloat32（复用缓冲）', () => {
  it('传入目标缓冲时复用并返回其子视图，不产生新分配', () => {
    const into = new Float32Array(8)
    const out = int16ToFloat32(new Int16Array([1, 2, 3, 4]), into)
    expect(out.buffer).toBe(into.buffer)
    expect(out.length).toBe(4)
    expect(out[0]).toBeCloseTo(1 / 32768, 12)
  })

  it('目标缓冲太小时退回新分配', () => {
    const out = int16ToFloat32(new Int16Array([1, 2, 3, 4]), new Float32Array(2))
    expect(out.length).toBe(4)
  })
})

describe('padWithSilence', () => {
  it('长度不足时补零到目标帧数', () => {
    const out = padWithSilence(new Float32Array([0.5, -0.5]), 3)
    expect(out.length).toBe(6)
    expect(Array.from(out)).toEqual([0.5, -0.5, 0, 0, 0, 0])
  })

  it('长度超出时裁剪到目标帧数（避免多推导致水位上涨）', () => {
    const out = padWithSilence(new Float32Array([0.5, -0.5, 0.3, 0.4]), 1)
    expect(out.length).toBe(2)
    expect(Array.from(out)).toEqual([0.5, -0.5])
  })

  it('长度正好时原样返回', () => {
    const input = new Float32Array([0.5, -0.5])
    expect(padWithSilence(input, 1)).toBe(input)
  })

  it('目标为 0 时返回空', () => {
    expect(padWithSilence(new Float32Array([0.1, 0.2]), 0).length).toBe(0)
  })
})

describe('重采样比例稳定性（防止"有时变调"）', () => {
  /** 模拟 audio-player 里的比例更新：长期平均帧率 + ±2% 钳制 + 每次最多变化 0.2% */
  function nextRatio(current: number, avgFps: number, videoFps: number): number {
    const target = Math.min(1.02, Math.max(0.98, videoFps / avgFps))
    const delta = Math.min(0.002, Math.max(-0.002, target - current))
    return Math.min(1.02, Math.max(0.98, current + delta))
  }

  it('帧率在大范围内抖动时，比例每步变化不超过 0.2%（避免可闻的音调跳变）', () => {
    let ratio = 1
    const fpsSamples = [60.7, 56.2, 64.0, 59.0, 63.8, 58.4, 61.9, 55.1]
    for (const fps of fpsSamples) {
      const next = nextRatio(ratio, fps, 60)
      expect(Math.abs(next - ratio)).toBeLessThanOrEqual(0.002 + 1e-9)
      ratio = next
    }
  })

  it('真实偏差（60.7fps）最终收敛到约 0.988，且不超过 ±2%', () => {
    let ratio = 1
    for (let index = 0; index < 40; index += 1) ratio = nextRatio(ratio, 60.7, 60)
    expect(ratio).toBeCloseTo(60 / 60.7, 2)
    expect(ratio).toBeGreaterThanOrEqual(0.98)
    expect(ratio).toBeLessThanOrEqual(1.02)
  })

  it('极端帧率也不会让比例超出 ±2%', () => {
    let ratio = 1
    // 帧率极低（模拟落后）→ target 大于 1，比例上升但被钳制在 1.02
    for (let index = 0; index < 100; index += 1) ratio = nextRatio(ratio, 30, 60)
    expect(ratio).toBe(1.02)
    // 帧率极高（模拟超前）→ target 小于 1，比例下降但被钳制在 0.98
    for (let index = 0; index < 100; index += 1) ratio = nextRatio(ratio, 120, 60)
    expect(ratio).toBe(0.98)
  })
})
