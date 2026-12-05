import { describe, expect, it } from 'vitest'
import { FrameClock } from '../src/clock.ts'

const CORE_FPS = 60 // QuickNES 实测上报值（不是 60.0988）
const CORE_FRAME_MS = 1000 / CORE_FPS

/** 模拟 ticks：显示器以 displayHz 刷新，共 seconds 秒。 */
function simulate(displayHz: number, seconds: number, fps = CORE_FPS) {
  const clock = new FrameClock({ fps })
  const tickMs = 1000 / displayHz
  const totalTicks = Math.round(seconds * displayHz)
  let frames = 0
  for (let tick = 0; tick <= totalTicks; tick += 1) {
    frames += clock.advance(tick * tickMs)
  }
  return { frames, clock, expectedFrames: (seconds * 1000) / (1000 / fps) }
}

describe('FrameClock', () => {
  it('第一次 advance 只记录起点，不推进帧', () => {
    const clock = new FrameClock({ fps: 60 })
    expect(clock.advance(1000)).toBe(0)
    expect(clock.frames).toBe(0)
  })

  it('60Hz 显示器 + 60fps 内核：10 分钟误差 ≤ 1 帧', () => {
    const { frames, expectedFrames, clock } = simulate(60, 600)
    expect(Math.abs(frames - expectedFrames)).toBeLessThanOrEqual(1)
    expect(clock.droppedFrames).toBe(0)
  })

  it('144Hz 显示器 + 60fps 内核：不重复也不丢帧（帧数由时间决定）', () => {
    const { frames, expectedFrames, clock } = simulate(144, 600)
    expect(Math.abs(frames - expectedFrames)).toBeLessThanOrEqual(1)
    expect(clock.droppedFrames).toBe(0)
  })

  it('显示器 59.94Hz + 内核 60fps：10 分钟仍不漂移（累加器吸收差值）', () => {
    const { frames, expectedFrames } = simulate(59.94, 600)
    expect(Math.abs(frames - expectedFrames)).toBeLessThanOrEqual(2)
  })

  it('标签页长时间挂起后只补 maxCatchUpFrames 帧，并记录丢弃', () => {
    const clock = new FrameClock({ fps: 60, maxCatchUpFrames: 4 })
    clock.advance(0)
    // 挂起 5 秒 → 理论上欠 300 帧
    const frames = clock.advance(5000)
    expect(frames).toBe(4)
    expect(clock.droppedFrames).toBeGreaterThan(290)
    // 追帧后不应遗留巨大积压，下一次 tick 恢复正常节奏
    expect(clock.advance(5000 + CORE_FRAME_MS)).toBe(1)
  })

  it('时间回退（时钟跳变）不会推进帧', () => {
    const clock = new FrameClock({ fps: 60 })
    clock.advance(1000)
    expect(clock.advance(900)).toBe(0)
    expect(clock.frames).toBe(0)
  })

  it('reset 后从新起点重新计时（暂停恢复用）', () => {
    const clock = new FrameClock({ fps: 60 })
    clock.advance(0)
    clock.advance(CORE_FRAME_MS * 10)
    clock.reset(10_000)
    expect(clock.advance(10_000 + CORE_FRAME_MS)).toBe(1)
  })

  it('非法 fps 直接拒绝', () => {
    expect(() => new FrameClock({ fps: 0 })).toThrow(RangeError)
  })

  it('未被消费的预算可以退回，下一次 tick 在追帧上限内补齐', () => {
    const clock = new FrameClock({ fps: 60, maxCatchUpFrames: 4 })
    clock.advance(0)
    const first = clock.advance(50) // 50ms = 3 帧
    expect(first).toBe(3)
    clock.restoreFrames(first)
    // 退回的 50ms 加上下一 tick 的 16.67ms = 4 帧（不超过追帧上限）
    expect(clock.advance(50 + CORE_FRAME_MS)).toBe(4)
  })

  it('退回非法/负数帧不会产生负时间', () => {
    const clock = new FrameClock({ fps: 60 })
    clock.advance(0)
    clock.restoreFrames(-5)
    clock.restoreFrames(Number.NaN)
    expect(clock.pendingMs).toBe(0)
    expect(clock.advance(CORE_FRAME_MS)).toBe(1)
  })
})
