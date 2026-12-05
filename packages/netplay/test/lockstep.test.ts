import { describe, expect, it } from 'vitest'
import { createSimulatedNetwork } from '@erg/testkit/simulated-network'
import { LockstepEngine, MAX_INPUT_DELAY, type Slot, recommendInputDelay } from '../src/lockstep.ts'
import { PROTOCOL_VERSION, decode, encode, type Message } from '@erg/protocol'
import { applyTurbo, turboConfigFromHz } from '@erg/input'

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

    // 每个 tick：逐帧"采样 → 推进"（引擎要求每个帧的输入只写一次，采样必须跑在推进前面）
    for (;;) {
      engineA.sampleLocalInput(scriptA(engineA.frame + engineA.inputDelay))
      engineB.sampleLocalInput(scriptB(engineB.frame + engineB.inputDelay))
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
  it('resyncTo 会清空历史并重新预填（desync 恢复的对齐基元）', () => {
    const packets: Packet[] = []
    const engine = new LockstepEngine({
      localSlot: 0,
      players: 2,
      inputDelay: 4,
      send: (p) => packets.push(p),
    })
    // 先推进几帧并采样一些输入
    for (let index = 0; index < 5; index += 1) engine.sampleLocalInput(0b1)
    engine.receiveInput({ frame: 2, slot: 1, samples: [[2, 0b1]] })
    expect(engine.frame).toBe(0)

    engine.resyncTo(100)
    expect(engine.frame).toBe(100)
    // 预填重新发出：从 100 起覆盖 inputDelay 帧
    const last = packets.at(-1)!
    expect(last.samples.length).toBe(4)
    expect(last.samples[0]![0]).toBe(100)
    // 旧的 remote 输入被清掉（不会用旧输入跑新帧）
    expect(engine.waiting).toBe(true)
  })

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

  it('双人且对端无输入时等待（不猜测），第一次卡顿就请求补发', () => {
    const packets: Packet[] = []
    const engine = new LockstepEngine({
      localSlot: 0,
      players: 2,
      inputDelay: 3,
      send: (p) => packets.push(p),
    })
    expect(engine.waiting).toBe(true)
    expect(engine.tryAdvance()).toBeNull()
    expect(engine.statsSnapshot.stallTicks).toBe(1)
    expect(engine.statsSnapshot.resends).toBe(1)
    expect(packets.at(-1)!.samples.some(([frame]) => frame === 0)).toBe(true)
    // 第二次仍卡住时不重复刷包；第四次再补发一次
    expect(engine.tryAdvance()).toBeNull()
    expect(engine.statsSnapshot.resends).toBe(1)
    expect(engine.tryAdvance()).toBeNull()
    expect(engine.tryAdvance()).toBeNull()
    expect(engine.statsSnapshot.resends).toBe(2)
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

describe('lockstep · 输入不可覆写（desync 防护）', () => {
  it('重复采样同一帧不会改写已发出的输入', () => {
    const sent: Packet[] = []
    const engine = new LockstepEngine({ localSlot: 0, players: 1, inputDelay: 3, send: (p) => sent.push(p) })
    engine.sampleLocalInput(0b0001)
    const firstFrame = sent[sent.length - 1]!.frame
    engine.sampleLocalInput(0b1111) // 还没推进，重复采样
    const resent = sent.filter((packet) => packet.frame === firstFrame)
    // 该帧只会被发一次（或作为后续帧的冗余原样重发，值不变）
    for (const packet of resent) {
      const sample = packet.samples.find(([frame]) => frame === firstFrame)
      expect(sample?.[1]).toBe(0b0001)
    }
  })

  it('运行中提高延迟会补齐额外未来帧，并拒绝降低延迟', () => {
    const sent: Packet[] = []
    const engine = new LockstepEngine({ localSlot: 0, players: 1, inputDelay: 2, send: (p) => sent.push(p) })
    engine.sampleLocalInput(0b0001) // 采样帧 2
    expect(engine.tryAdvance()?.frame).toBe(0)
    engine.sampleLocalInput(0b0010) // 采样帧 3
    const before = sent.length

    expect(engine.applyInputDelay(4)).toBe(true)
    expect(engine.inputDelay).toBe(4)
    // 帧 4 是新增的窗口，必须随包发出去，否则对端永远缺这一帧
    const extra = sent
      .slice(before)
      .flatMap((packet) => packet.samples)
      .find(([frame]) => frame === 4)
    expect(extra?.[1]).toBe(0b0010)
    expect(engine.applyInputDelay(2)).toBe(false)

    // 提高延迟后继续逐帧推进，不应出现"ownInputs 缺帧"的永久卡死
    for (let index = 0; index < 30; index += 1) {
      engine.sampleLocalInput(0)
      expect(engine.tryAdvance()).not.toBeNull()
    }
  })

  it('等待对端期间不产生"补位分叉"：输入缺失时宁可等待', () => {
    const engine = new LockstepEngine({ localSlot: 0, players: 2, inputDelay: 2, send: () => {} })
    // 不给对端任何输入 → 应等待，而不是用 currentBits 补位推进
    engine.sampleLocalInput(0b1010)
    expect(engine.tryAdvance()).toBeNull()
    expect(engine.statsSnapshot.stallTicks).toBeGreaterThan(0)
  })

  it('两端推进节奏不同（一快一慢）时，同帧输入仍完全一致', () => {
    const sentA: Packet[] = []
    const sentB: Packet[] = []
    const engineA = new LockstepEngine({
      localSlot: 0,
      players: 2,
      inputDelay: 3,
      send: (p) => sentA.push(p),
    })
    const engineB = new LockstepEngine({
      localSlot: 1,
      players: 2,
      inputDelay: 3,
      send: (p) => sentB.push(p),
    })
    const deliver = (): void => {
      for (const packet of sentA.splice(0)) engineB.receiveInput(packet)
      for (const packet of sentB.splice(0)) engineA.receiveInput(packet)
    }
    deliver()
    const pairsA: string[] = []
    const pairsB: string[] = []
    // A 每次跑 2 帧、B 每次跑 1 帧，模拟不同 rAF 节奏
    for (let round = 0; round < 300; round += 1) {
      for (let step = 0; step < 2; step += 1) {
        engineA.sampleLocalInput(round % 2 ? 0b1100 : 0b0011)
        const stepA = engineA.tryAdvance()
        if (stepA) pairsA.push(`${stepA.frame}:${stepA.bits[0]}:${stepA.bits[1]}`)
      }
      engineB.sampleLocalInput(round % 3 ? 0b0101 : 0b1010)
      const stepB = engineB.tryAdvance()
      if (stepB) pairsB.push(`${stepB.frame}:${stepB.bits[0]}:${stepB.bits[1]}`)
      deliver()
    }
    const common = Math.min(pairsA.length, pairsB.length)
    expect(common).toBeGreaterThan(30)
    expect(pairsA.slice(0, common)).toEqual(pairsB.slice(0, common))
  })
})

describe('lockstep · 连发（autofire）在联机下也生效', () => {
  it('sampleFrame 指向"下一次采样将被消费的帧"，连发节奏由它决定', () => {
    const engine = new LockstepEngine({ localSlot: 0, players: 1, inputDelay: 3, send: () => {} })
    // 初始预填了 [0,3)，所以下一次采样对应帧 3
    expect(engine.sampleFrame).toBe(3)
    engine.sampleLocalInput(0)
    expect(engine.sampleFrame).toBe(4)
  })

  it('连发相位只由帧号决定（与墙钟/本地计数器无关，两端不会错拍）', () => {
    const options = turboConfigFromHz(20)
    const shoot = 1 << 9 // x 位 = 连发键（applyTurbo 会把它映射成 b 位脉冲）
    // 20Hz = 周期 3 帧（1 帧按 / 2 帧放）
    const pattern = [0, 1, 2, 3, 4, 5].map((frame) => applyTurbo(shoot, frame, options))
    expect(pattern.filter((bits) => (bits & 0b1) !== 0)).toHaveLength(2)
    // 同一帧号 + 同一配置 → 结果必然相同
    for (let frame = 0; frame < 60; frame += 1) {
      expect(applyTurbo(shoot, frame, options)).toBe(applyTurbo(shoot, frame, options))
    }
  })
})

describe('观战者（spectator）', () => {
  it('不产生输入，只按两个玩家的输入逐帧推进', () => {
    const spectator = new LockstepEngine({
      localSlot: 0,
      players: 2,
      inputDelay: 2,
      spectator: true,
      send: () => {},
    })
    // 一个真玩家 + 一个观测端：玩家的输入包，观战者必须两边都收
    spectator.receiveInput({
      frame: 0,
      slot: 0,
      samples: [
        [0, 0x01],
        [1, 0x02],
      ],
    })
    spectator.receiveInput({
      frame: 0,
      slot: 1,
      samples: [
        [0, 0x10],
        [1, 0x20],
      ],
    })

    // 每个 tick 最多推一帧（与玩家侧一致）
    const first = spectator.tryAdvance()
    expect(first?.frame).toBe(0)
    expect(first?.bits).toEqual([0x01, 0x10])
    const second = spectator.tryAdvance()
    expect(second?.bits).toEqual([0x02, 0x20])
  })

  it('缺任一玩家的输入就停下等（不能靠猜，猜了就与玩家画面跑偏）', () => {
    const spectator = new LockstepEngine({
      localSlot: 0,
      players: 2,
      inputDelay: 2,
      spectator: true,
      send: () => {},
    })
    spectator.receiveInput({ frame: 0, slot: 0, samples: [[0, 0x01]] })
    expect(spectator.tryAdvance()).toBeNull()
    expect(spectator.waiting).toBe(true)
    spectator.receiveInput({ frame: 0, slot: 1, samples: [[0, 0x02]] })
    expect(spectator.waiting).toBe(false) // 齐了：可以推
    expect(spectator.tryAdvance()?.bits).toEqual([0x01, 0x02])
    expect(spectator.waiting).toBe(true) // 推完就看下一帧，当然还没到
  })

  it('绝不发送自己的输入包（观战不占用带宽预算）', () => {
    const sent: unknown[] = []
    const spectator = new LockstepEngine({
      localSlot: 0,
      players: 2,
      inputDelay: 2,
      spectator: true,
      send: (packet) => sent.push(packet),
    })
    spectator.sampleLocalInput(0xff)
    expect(sent).toHaveLength(0)
  })

  it('slot 0 的输入不会被当成"自己的回声"丢掉（观战者两个槽位都要）', () => {
    const spectator = new LockstepEngine({
      localSlot: 0,
      players: 2,
      inputDelay: 2,
      spectator: true,
      send: () => {},
    })
    // localSlot=0，但 slot 0 的包来自玩家，绝不能忽略
    spectator.receiveInput({ frame: 0, slot: 0, samples: [[0, 0x80]] })
    spectator.receiveInput({ frame: 0, slot: 1, samples: [[0, 0x00]] })
    expect(spectator.tryAdvance()?.bits).toEqual([0x80, 0x00])
  })
})

describe('lockstep · 恶意/异常输入包的防御', () => {
  it('远超未来窗口的帧号不会被缓存（Map 不能无限增长）', () => {
    const engine = new LockstepEngine({ localSlot: 0, players: 2, inputDelay: 2, send: () => {} })
    const before = engine.bufferedFrames
    const samples = Array.from({ length: 1_000 }, (_, index) => [1_000_000 + index, 0xff] as [number, number])
    engine.receiveInput({ frame: 1_000_000, slot: 1, samples })
    expect(engine.bufferedFrames).toBe(before)
    expect(engine.statsSnapshot.stalePackets).toBeGreaterThan(0)
  })

  it('非法 slot / 非整数帧号被忽略，不会抛异常', () => {
    const engine = new LockstepEngine({ localSlot: 0, players: 2, inputDelay: 2, send: () => {} })
    const before = engine.bufferedFrames
    expect(() => engine.receiveInput({ frame: 0, slot: 9 as unknown as 0, samples: [[0, 1]] })).not.toThrow()
    expect(() => engine.receiveInput({ frame: 0, slot: 1, samples: [[1.5, 1]] })).not.toThrow()
    expect(engine.bufferedFrames).toBe(before)
  })
})
