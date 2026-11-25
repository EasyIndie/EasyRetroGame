/**
 * 测试与验收工具：headless 运行、脚本化输入、网络仿真（第 4/20 步完善）。
 * 只允许出现在 test/e2e 依赖中，禁止进入生产 bundle。
 */
import { FRAME_DURATION_MS } from '@erg/av'

export function framesToMs(frames: number): number {
  return frames * FRAME_DURATION_MS
}

export function msToFrames(ms: number): number {
  return Math.round(ms / FRAME_DURATION_MS)
}

/** 固定输入脚本：第 N 帧按下哪些键。用于确定性回放。 */
export interface InputScriptEntry {
  frame: number
  bits: number
}

export function isFrameAddressed(script: readonly InputScriptEntry[]): boolean {
  return script.every((entry, index) => index === 0 || entry.frame > script[index - 1]!.frame)
}
