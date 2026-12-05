import { describe, expect, it } from 'vitest'
import {
  NETPLAY_QUALITY_TARGETS,
  summarizeNetplayQuality,
  type NetplayQualitySample,
} from '../src/netplay-quality.ts'

function samples(count: number, patch: Partial<NetplayQualitySample> = {}): NetplayQualitySample[] {
  return Array.from({ length: count }, (_, index) => ({
    atMs: index * 1000,
    frame: index * 60,
    fps: 60,
    inputDelay: 4,
    stallRatio: 0,
    maxStallMs: 16,
    rttMs: 10,
    jitterMs: 2,
    desyncs: 0,
    resends: 0,
    path: 'lan',
    ...patch,
  }))
}

describe('summarizeNetplayQuality', () => {
  it('局域网 P2P 稳态：S 档，且百分位口径正确', () => {
    const report = summarizeNetplayQuality(samples(20), { mode: 'lan' })
    expect(report.grade).toBe('S')
    expect(report.sampleCount).toBe(15) // 默认丢掉前 5 秒
    expect(report.fps.p50).toBe(60)
    expect(report.rttMs.p95).toBe(10)
    expect(report.paths.lan).toBe(15)
    expect(report.failures).toEqual([])
  })

  it('公网中继 7 帧延迟：A 档，并说明离 S 差在哪', () => {
    const report = summarizeNetplayQuality(
      samples(20, { path: 'relay', rttMs: 30, jitterMs: 8, inputDelay: 7, stallRatio: 0.01 }),
      { mode: 'public' },
    )
    expect(report.grade).toBe('A')
    expect(report.failures).toEqual([])
    expect(report.warnings.join(' ')).toContain('输入延迟')
  })

  it('公网中继输入延迟超过 A 档：F，并给出具体原因', () => {
    const report = summarizeNetplayQuality(
      samples(20, { path: 'relay', inputDelay: 9, rttMs: 30, stallRatio: 0.06 }),
      { mode: 'public' },
    )
    expect(report.grade).toBe('F')
    expect(report.failures.join(' ')).toMatch(/输入延迟|卡顿率/)
  })

  it('出现 desync 一律 F，即使帧率和延迟都很好', () => {
    const report = summarizeNetplayQuality(samples(20, { desyncs: 1 }), { mode: 'lan' })
    expect(report.grade).toBe('F')
    expect(report.failures.join(' ')).toContain('不同步')
  })

  it('开局/预热阶段的坏样本不会永久判差', () => {
    const data = samples(20)
    for (let index = 0; index < 4; index += 1) {
      data[index] = { ...data[index]!, fps: 20, stallRatio: 0.9, maxStallMs: 500 }
    }
    const report = summarizeNetplayQuality(data, { mode: 'lan' })
    expect(report.grade).toBe('S')
    expect(report.fps.p05).toBe(60)
  })

  it('没有足够样本时不假装 S', () => {
    expect(summarizeNetplayQuality([], { mode: 'public' }).grade).toBe('F')
    expect(summarizeNetplayQuality(samples(2), { mode: 'public' }).grade).toBe('F')
  })

  it('LAN 与公网门槛不同：同样 7 帧延迟在 LAN 不合格', () => {
    const data = samples(20, { inputDelay: 7 })
    expect(summarizeNetplayQuality(data, { mode: 'public' }).grade).toBe('A')
    expect(summarizeNetplayQuality(data, { mode: 'lan' }).grade).toBe('F')
    expect(NETPLAY_QUALITY_TARGETS.lan.excellent.maxInputDelayP95).toBeLessThan(
      NETPLAY_QUALITY_TARGETS.public.excellent.maxInputDelayP95,
    )
  })
})
