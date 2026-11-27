import { describe, expect, it } from 'vitest'
import { createSimulatedNetwork } from '../../testkit/src/simulated-network.ts'
import { LockstepEngine, MAX_INPUT_DELAY, type Slot, recommendInputDelay } from '../src/lockstep.ts'
import { PROTOCOL_VERSION, decode, encode, type Message } from '@erg/protocol'

type Packet = { frame: number; slot: Slot; samples: Array<[number, number]> }

/** 用一个确定性脚本模拟玩家输入（只依赖帧号） */
const scriptA = (frame: number) => ((frame * 7919) % 97 < 40 ? 0b1000_0001 : 0)
const scriptB = (frame: number) => ((frame * 1049) % 89 < 25 ? 0b0001_0010 : 0)

/**
 * 端到端锁步仿真：
 *   双方各自跑一个 LockstepEngine，通过仿真网络交换输入包，
 *   用"每帧输入对"计算一个帧摘要，验证两端摘要序列完全一致。
 */
function runLockstep(options: {
  frames: number
  latencyMs: number
  jitterMs?: number
  lossRate?: number
  reorderRate?: number
  inputDelay?: number
  seed?: number
}): { hashesA: string[]; hashesB: string[]; framesRun: number; stalledTicks: number } {
  const network = createSimulatedNetwork<Packet>({
    latencyMs: options.latencyMs,
    jitterMs: options.jitterMs ?? 0,
    lossRate: options.lossRate ?? 0,
    reorderRate: options.reorderRate ?? 0,
    seed: options.seed ?? 7,
  })

  const inputDelay =
    options.inputDelay ??
    recommendInputDelay({ rttMs: options.latencyMs * 2, jitterMs: options.jitterMs ?? 0 })

  const engineA = new LockstepEngine({
    localSlot: 0,
    players: 2,
    inputDelay,
    send: (packet) => network.endpoints[0].send(packet),
  })
  const engineB = new LockstepEngine({
    localSlot: 1,
    players: 2,
    inputDelay,
    send: (packet) => network.endpoints[1].send(packet),
  })
  network.endpoints[0].onMessage((packet) => engineA.receiveInput(packet))
  network.endpoints[1].onMessage((packet) => engineB.receiveInput(packet))

  const hashesA: string[] = []
  const hashesB: string[] = []
  let framesRun = 0
  let stalledTicks = 0

  const FRAME_MS = 1000 / 60
  const maxTicks = options.frames * 12

  for (let tick = 0; tick < maxTicks; tick += 1) {
    if (framesRun >= options.frames && hashesB.length >= options.frames) break
    // 每个 tick：采样本地输入 → 推进所有可推进的帧 → 网络投递
    engineA.sampleLocalInput(scriptA(engineA.frame + engineA.inputDelay))
    engineB.sampleLocalInput(scriptB(engineB.frame + engineB.inputDelay))

    for (;;) {
      // A 达到目标帧数后停止推进（只让 B 追上），否则 A 会继续跑到 maxTicks
      const stepA = framesRun < options.frames ? engineA.tryAdvance() : null
      const stepB = engineB.tryAdvance()
      if (!stepA && !stepB) {
        stalledTicks += 1
        break
      }
      if (stepA) {
        hashesA.push(`${stepA.frame}:${stepA.bits[0]}:${stepA.bits[1]}`)
        framesRun += 1
      }
      if (stepB) {
        hashesB.push(`${stepB.frame}:${stepB.bits[0]}:${stepB.bits[1]}`)
      }
    }

    network.advance(FRAME_MS)
  }

  return { hashesA, hashesB, framesRun, stalledTicks }
}

describe('lockstep · 仿真网络', () => {
  it('同城（20ms RTT）：9000 帧双方输入序列完全一致', () => {
    const result = runLockstep({ frames: 9000, latencyMs: 10 })
    expect(result.framesRun).toBe(9000)
    expect(result.hashesA).toEqual(result.hashesB.slice(0, result.hashesA.length))
  })

  it('跨城 60ms RTT + 抖动 10ms：9000 帧仍完全一致', () => {
    const result = runLockstep({ frames: 9000, latencyMs: 30, jitterMs: 10 })
    expect(result.framesRun).toBe(9000)
    expect(result.hashesA).toEqual(result.hashesB.slice(0, result.hashesA.length))
  })

  it('1% 丢包：靠 3 帧冗余自愈，仍然一致且不卡死', () => {
    const result = runLockstep({ frames: 3000, latencyMs: 25, jitterMs: 8, lossRate: 0.01 })
    expect(result.framesRun).toBe(3000)
    expect(result.hashesA).toEqual(result.hashesB.slice(0, result.hashesA.length))
  })

  it('乱序 2%：仍然一致（冗余帧吸收乱序）', () => {
    const result = runLockstep({ frames: 3000, latencyMs: 25, jitterMs: 6, reorderRate: 0.02 })
    expect(result.framesRun).toBe(3000)
    expect(result.hashesA).toEqual(result.hashesB.slice(0, result.hashesA.length))
  })

  it('恶劣网络（60ms 抖动 + 2% 丢包 + 2% 乱序）仍能跑完 3000 帧且一致', () => {
    const result = runLockstep({
      frames: 3000,
      latencyMs: 40,
      jitterMs: 30,
      lossRate: 0.02,
      reorderRate: 0.02,
      inputDelay: MAX_INPUT_DELAY,
    })
    expect(result.framesRun).toBe(3000)
    expect(result.hashesA).toEqual(result.hashesB.slice(0, result.hashesA.length))
  })
})

describe('lockstep · 起跑与状态', () => {
  it('起跑预填避免死锁：双方都不等待即可推进', () => {
    const packets: Packet[] = []
    const engine = new LockstepEngine({
      localSlot: 0,
      players: 1,
      inputDelay: 4,
      send: (p) => packets.push(p),
    })
    // 单人：自己的输入预填后立刻可推进
    expect(engine.tryAdvance()).not.toBeNull()
    expect(packets.length).toBe(1)
    expect(packets[0]!.samples.length).toBe(4)
  })

  it('双人且对端无输入时等待（不猜测）', () => {
    const engine = new LockstepEngine({ localSlot: 0, players: 2, inputDelay: 3, send: () => {} })
    expect(engine.waiting).toBe(true)
    expect(engine.tryAdvance()).toBeNull()
    expect(engine.statsSnapshot.stallTicks).toBe(1)
  })

  it('收到对端预填输入后立刻可推进', () => {
    const engine = new LockstepEngine({ localSlot: 0, players: 2, inputDelay: 2, send: () => {} })
    engine.receiveInput({
      frame: 0,
      slot: 1,
      samples: [
        [0, 0b1],
        [1, 0b0],
      ],
    })
    const step = engine.tryAdvance()
    expect(step).not.toBeNull()
    expect(step!.bits).toEqual([0, 0b1])
  })

  it('过期输入包被忽略并计数（冗余的正常副作用）', () => {
    const engine = new LockstepEngine({ localSlot: 0, players: 2, inputDelay: 2, send: () => {} })
    engine.receiveInput({ frame: 0, slot: 1, samples: [[0, 0]] })
    engine.tryAdvance()
    engine.receiveInput({ frame: 0, slot: 1, samples: [[0, 1]] })
    expect(engine.statsSnapshot.stalePackets).toBe(1)
  })

  it('本地输入被排到 frame + inputDelay 生效', () => {
    const engine = new LockstepEngine({ localSlot: 0, players: 1, inputDelay: 3, send: () => {} })
    engine.sampleLocalInput(0b1010)
    const seen: number[] = []
    for (let index = 0; index < 6; index += 1) {
      const step = engine.tryAdvance()
      if (step) seen.push(step.bits[0])
    }
    // 前 3 帧是预填的 0，第 4 帧才是 0b1010
    expect(seen.slice(0, 3)).toEqual([0, 0, 0])
    expect(seen[3]).toBe(0b1010)
  })

  it('非法 inputDelay 直接拒绝', () => {
    expect(() => new LockstepEngine({ localSlot: 0, players: 1, inputDelay: 0, send: () => {} })).toThrow(
      RangeError,
    )
    expect(() => new LockstepEngine({ localSlot: 0, players: 1, inputDelay: 99, send: () => {} })).toThrow(
      RangeError,
    )
  })
})

describe('protocol · 编解码与校验', () => {
  it('往返编解码', () => {
    const message: Message = {
      t: 'input',
      v: PROTOCOL_VERSION,
      frame: 123,
      slot: 1,
      samples: [
        [121, 1],
        [122, 0],
        [123, 16],
      ],
    }
    expect(decode(encode(message))).toEqual(message)
  })

  it('版本不匹配抛 version 错误', () => {
    expect(() => decode(JSON.stringify({ t: 'ready', v: 99, ready: true }))).toThrowError(/协议版本/)
  })

  it('畸形输入被拒绝（不会静默接受）', () => {
    expect(() => decode('not json')).toThrowError()
    expect(() =>
      decode(JSON.stringify({ t: 'input', v: PROTOCOL_VERSION, frame: 1, slot: 5, samples: [] })),
    ).toThrowError()
    expect(() =>
      decode(JSON.stringify({ t: 'input', v: PROTOCOL_VERSION, frame: 1, slot: 0, samples: [[1]] })),
    ).toThrowError()
  })

  it('未知类型被拒绝', () => {
    expect(() => decode(JSON.stringify({ t: 'nope', v: PROTOCOL_VERSION }))).toThrowError(/未知消息类型/)
  })
})
