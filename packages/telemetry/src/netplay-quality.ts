/**
 * 联机体验指标：把"感觉卡 / 延迟高"变成可复现的数字。
 *
 * 数据只来自 NetplaySession 的周期性快照：帧号、FPS、输入延迟、卡顿率、RTT/抖动、
 * desync 次数。**不采集按键、ROM、画面或任何房间身份**。
 *
 * 口径与 HUD/门禁一致：所有百分位走 `percentile()`，避免"看板上 95% 和现场不一样"。
 */
import { percentile } from './index.ts'

export type NetplayPath = 'lan' | 'wan' | 'relay' | 'virtual' | 'unknown'
export type NetplayQualityMode = 'lan' | 'public'
export type NetplayQualityGrade = 'S' | 'A' | 'F'

/** 一次周期性采样（建议每秒一次）。 */
export interface NetplayQualitySample {
  /** 采样时刻，毫秒（建议用 performance.now，单调） */
  atMs: number
  /** 已模拟帧号 */
  frame: number
  /** 当前实际推进帧率（帧/秒） */
  fps: number
  /** 当前输入延迟（帧） */
  inputDelay: number
  /** 最近窗口内因等输入没有推进的比例 0..1 */
  stallRatio: number
  /** 单次最长等待（毫秒） */
  maxStallMs: number
  /** 对端 RTT 中位数（毫秒） */
  rttMs: number
  /** RTT 抖动（毫秒，标准差） */
  jitterMs: number
  /** 累计 desync 次数 */
  desyncs: number
  /** 累计补发次数（诊断用，不作为体验失败条件） */
  resends: number
  path: NetplayPath
}

export interface MetricSummary {
  p05: number
  p50: number
  p95: number
  max: number
  mean: number
}

/**
 * 体验门槛。
 *
 * `excellent` = S（无感），`acceptable` = A（可玩）；两项都不满足 = F。
 * 不用 B/C 这种模糊档位：只要没达到 A，就应当能说清是哪一项拖后腿。
 */
export interface NetplayQualityTargets {
  /** 每秒 FPS 的低分位（抓持续慢，而不是单次抖动） */
  minFpsP05: number
  /** 每秒卡顿率的高分位（抓持续停顿） */
  maxStallRatioP95: number
  /** 单次最长等待 */
  maxStallMs: number
  /** 输入延迟高分位（帧） */
  maxInputDelayP95: number
  /** RTT 高分位 */
  maxRttP95Ms: number
  /** RTT 抖动高分位 */
  maxJitterP95Ms: number
}

export interface NetplayQualityThresholds {
  excellent: NetplayQualityTargets
  acceptable: NetplayQualityTargets
}

/**
 * 为什么 LAN 和公网用不同门槛：
 *   - LAN P2P 的物理上限是几毫秒，没有理由容忍 100ms 输入延迟；
 *   - 公网中继多一跳，RTT 25–60ms 是常态，目标应允许 6 帧（约 100ms）输入延迟，
 *     A 档允许 7 帧（约 117ms），再高就不适合动作游戏。
 *
 * 帧长按 NES/QuickNES 的 60fps = 16.67ms 计。
 */
export const NETPLAY_QUALITY_TARGETS: Record<NetplayQualityMode, NetplayQualityThresholds> = {
  lan: {
    excellent: {
      minFpsP05: 59.4,
      maxStallRatioP95: 0.01,
      maxStallMs: 50,
      maxInputDelayP95: 4,
      maxRttP95Ms: 30,
      maxJitterP95Ms: 10,
    },
    acceptable: {
      minFpsP05: 59,
      maxStallRatioP95: 0.03,
      maxStallMs: 100,
      maxInputDelayP95: 5,
      maxRttP95Ms: 60,
      maxJitterP95Ms: 20,
    },
  },
  public: {
    excellent: {
      minFpsP05: 59.4,
      maxStallRatioP95: 0.01,
      maxStallMs: 50,
      maxInputDelayP95: 6,
      maxRttP95Ms: 60,
      maxJitterP95Ms: 30,
    },
    acceptable: {
      minFpsP05: 59,
      maxStallRatioP95: 0.03,
      maxStallMs: 100,
      maxInputDelayP95: 7,
      maxRttP95Ms: 100,
      maxJitterP95Ms: 50,
    },
  },
}

export interface NetplayQualityReport {
  sampleCount: number
  durationMs: number
  mode: NetplayQualityMode
  /** 出现过的主要链路；unknown 表示采样时还没拿到 ICE 结果 */
  paths: Partial<Record<NetplayPath, number>>
  fps: MetricSummary
  stallRatio: MetricSummary
  maxStallMs: number
  inputDelay: MetricSummary
  rttMs: MetricSummary
  jitterMs: MetricSummary
  desyncs: number
  resends: number
  grade: NetplayQualityGrade
  /** 未达到 A 的硬原因；S 档为空 */
  failures: string[]
  /** 未达到 S 但仍在 A 档的原因；便于优化而不是直接判失败 */
  warnings: string[]
  targets: NetplayQualityThresholds
}

export interface NetplayQualityOptions {
  mode?: NetplayQualityMode
  /**
   * 丢掉开头这段采样（默认 5 秒）。
   * 建链、ROM 加载、输入延迟爬升不应算进"稳态体验"，否则每次开局都被判差。
   */
  warmupMs?: number
}

function summary(values: readonly number[]): MetricSummary {
  if (values.length === 0) {
    return { p05: Number.NaN, p50: Number.NaN, p95: Number.NaN, max: Number.NaN, mean: Number.NaN }
  }
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length
  return {
    p05: percentile(values, 0.05),
    p50: percentile(values, 0.5),
    p95: percentile(values, 0.95),
    max: Math.max(...values),
    mean,
  }
}

function compare(
  target: NetplayQualityTargets,
  report: Pick<
    NetplayQualityReport,
    'fps' | 'stallRatio' | 'maxStallMs' | 'inputDelay' | 'rttMs' | 'jitterMs'
  >,
): string[] {
  const failures: string[] = []
  if (!(report.fps.p05 >= target.minFpsP05)) {
    failures.push(`FPS p05 ${report.fps.p05.toFixed(1)} < ${target.minFpsP05}`)
  }
  if (!(report.stallRatio.p95 <= target.maxStallRatioP95)) {
    failures.push(
      `卡顿率 p95 ${(report.stallRatio.p95 * 100).toFixed(1)}% > ${(target.maxStallRatioP95 * 100).toFixed(0)}%`,
    )
  }
  if (!(report.maxStallMs <= target.maxStallMs)) {
    failures.push(`最长停顿 ${Math.round(report.maxStallMs)}ms > ${target.maxStallMs}ms`)
  }
  if (!(report.inputDelay.p95 <= target.maxInputDelayP95)) {
    failures.push(`输入延迟 p95 ${report.inputDelay.p95.toFixed(1)} 帧 > ${target.maxInputDelayP95}`)
  }
  if (!(report.rttMs.p95 <= target.maxRttP95Ms)) {
    failures.push(`RTT p95 ${Math.round(report.rttMs.p95)}ms > ${target.maxRttP95Ms}ms`)
  }
  if (!(report.jitterMs.p95 <= target.maxJitterP95Ms)) {
    failures.push(`抖动 p95 ${Math.round(report.jitterMs.p95)}ms > ${target.maxJitterP95Ms}ms`)
  }
  return failures
}

/**
 * 汇总一段对局采样并给出 S/A/F。
 *
 * 注意：F 也可能是"没有样本"或"有 desync"，不要只看数值。
 */
export function summarizeNetplayQuality(
  samples: readonly NetplayQualitySample[],
  options: NetplayQualityOptions = {},
): NetplayQualityReport {
  const mode = options.mode ?? 'public'
  const targets = NETPLAY_QUALITY_TARGETS[mode]
  const warmupMs = options.warmupMs ?? 5_000
  const firstAt = samples[0]?.atMs
  const steady =
    firstAt === undefined || warmupMs <= 0
      ? [...samples]
      : samples.filter((sample) => sample.atMs - firstAt >= warmupMs)

  const paths: Partial<Record<NetplayPath, number>> = {}
  for (const sample of steady) paths[sample.path] = (paths[sample.path] ?? 0) + 1

  const fps = summary(steady.map((sample) => sample.fps))
  const stallRatio = summary(steady.map((sample) => sample.stallRatio))
  const inputDelay = summary(steady.map((sample) => sample.inputDelay))
  const rttMs = summary(steady.map((sample) => sample.rttMs))
  const jitterMs = summary(steady.map((sample) => sample.jitterMs))
  const maxStallMs = steady.length === 0 ? 0 : Math.max(...steady.map((sample) => sample.maxStallMs))
  const desyncs = steady.reduce((max, sample) => Math.max(max, sample.desyncs), 0)
  const resends = steady.length === 0 ? 0 : steady[steady.length - 1]!.resends
  const durationMs = steady.length < 2 ? 0 : Math.max(0, steady[steady.length - 1]!.atMs - steady[0]!.atMs)

  const base = { fps, stallRatio, maxStallMs, inputDelay, rttMs, jitterMs }
  const failures: string[] = []
  if (steady.length === 0) failures.push('没有稳态采样（对局太短或还在预热）')
  if (desyncs > 0) failures.push(`检测到 ${desyncs} 次不同步`)

  const excellentFailures = compare(targets.excellent, base)
  const acceptableFailures = compare(targets.acceptable, base)
  failures.push(...acceptableFailures)

  let grade: NetplayQualityGrade = 'F'
  if (failures.length === 0) grade = excellentFailures.length === 0 ? 'S' : 'A'

  return {
    sampleCount: steady.length,
    durationMs,
    mode,
    paths,
    ...base,
    desyncs,
    resends,
    grade,
    failures,
    warnings: grade === 'S' ? [] : excellentFailures,
    targets,
  }
}
