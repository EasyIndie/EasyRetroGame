import { describe, expect, it } from 'vitest'
import { createMockEmulator } from '@erg/emulator-core'
import { buildTestRom } from '@erg/emulator-core/tools/test-rom'
import { createSimulatedNetwork } from '@erg/testkit/simulated-network'
import { RollbackEngine } from '../src/rollback.ts'

const ROM = buildTestRom()

const scriptA = (frame: number) => ((frame * 7919) % 97 < 40 ? 0b1000_0001 : 0)
const scriptB = (frame: number) => ((frame * 1049) % 89 < 25 ? 0b0001_0010 : 0)

function hex(state: Uint8Array): string {
  return Buffer.from(state).toString('hex')
}

function runRollback(options: {
  frames: number
  latencyMs: number
  jitterMs?: number
  lossRate?: number
  seed?: number
}): { stateA: Uint8Array; stateB: Uint8Array; rollbacks: { a: number; b: number } } {
  const network = createSimulatedNetwork<{ frame: number; slot: 0 | 1; samples: Array<[number, number]> }>({
    latencyMs: options.latencyMs,
    jitterMs: options.jitterMs ?? 0,
    lossRate: options.lossRate ?? 0,
    seed: options.seed ?? 7,
  })
  const emulatorA = createMockEmulator()
  const emulatorB = createMockEmulator()
  emulatorA.loadRom(ROM)
  emulatorB.loadRom(ROM)

  const engineA = new RollbackEngine(emulatorA, {
    localSlot: 0,
    players: 2,
    send: (packet) => network.endpoints[0].send(packet),
  })
  const engineB = new RollbackEngine(emulatorB, {
    localSlot: 1,
    players: 2,
    send: (packet) => network.endpoints[1].send(packet),
  })
  network.endpoints[0].onMessage((packet) => engineA.receiveInput(packet))
  network.endpoints[1].onMessage((packet) => engineB.receiveInput(packet))

  const FRAME_MS = 1000 / 60
  for (let tick = 0; tick < options.frames; tick += 1) {
    engineA.sampleLocalInput(scriptA(engineA.frame))
    engineB.sampleLocalInput(scriptB(engineB.frame))
    engineA.step()
    engineB.step()
    network.advance(FRAME_MS)
  }
  // 让在途输入全部到达并触发回滚
  for (let tick = 0; tick < 30; tick += 1) network.advance(FRAME_MS)

  return {
    stateA: emulatorA.serialize(),
    stateB: emulatorB.serialize(),
    rollbacks: { a: engineA.statsSnapshot.rollbacks, b: engineB.statsSnapshot.rollbacks },
  }
}

describe('rollback engine · 仿真网络', () => {
  it('同城低延迟：300 帧后两端内核状态完全一致', () => {
    const result = runRollback({ frames: 300, latencyMs: 5 })
    expect(hex(result.stateA)).toBe(hex(result.stateB))
  })

  it('跨城延迟 + 抖动：回滚后仍收敛到一致状态', () => {
    const result = runRollback({ frames: 300, latencyMs: 30, jitterMs: 10 })
    expect(hex(result.stateA)).toBe(hex(result.stateB))
    // 有延迟就必然有预测错误 → 回滚计数 > 0
    expect(result.rollbacks.a + result.rollbacks.b).toBeGreaterThan(0)
  })

  it('丢包下靠冗余 + 回滚自愈，状态仍一致', () => {
    const result = runRollback({ frames: 300, latencyMs: 25, jitterMs: 8, lossRate: 0.01 })
    expect(hex(result.stateA)).toBe(hex(result.stateB))
  })
})

describe('rollback engine · 基础行为', () => {
  it('本地输入立即生效：waiting 恒为 false，step 恒推进', () => {
    const emulator = createMockEmulator()
    emulator.loadRom(ROM)
    const engine = new RollbackEngine(emulator, { localSlot: 0, players: 2, send: () => {} })
    expect(engine.waiting).toBe(false)
    engine.sampleLocalInput(0b1)
    const step = engine.step()
    expect(step.frame).toBe(0)
    expect(engine.frame).toBe(1)
    expect(engine.statsSnapshot.simulatedFrames).toBe(1)
  })

  it('回滚只回退到有快照的帧，不越界', () => {
    const emulator = createMockEmulator()
    emulator.loadRom(ROM)
    const engine = new RollbackEngine(emulator, { localSlot: 0, players: 2, send: () => {} })
    for (let i = 0; i < 20; i += 1) {
      engine.sampleLocalInput(0)
      engine.step()
    }
    // 迟到 30 帧的输入：超出窗口，忽略且不崩溃
    engine.receiveInput({ frame: 0, slot: 1, samples: [[0, 0b1]] })
    expect(engine.statsSnapshot.stalePackets).toBe(1)
    expect(engine.frame).toBe(20)
  })
})
