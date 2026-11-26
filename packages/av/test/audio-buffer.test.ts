import { describe, expect, it } from 'vitest'
import {
  AudioRingBuffer,
  MAX_RATE_CORRECTION,
  StreamResampler,
  computeRateCorrection,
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

  it('水位偏低时加速，偏高时减速，且都限制在 ±0.2%', () => {
    expect(computeRateCorrection(0, 1000)).toBeCloseTo(1 - MAX_RATE_CORRECTION, 9)
    expect(computeRateCorrection(2000, 1000)).toBeCloseTo(1 + MAX_RATE_CORRECTION, 9)
    expect(computeRateCorrection(-500, 1000)).toBeCloseTo(1 - MAX_RATE_CORRECTION, 9)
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
