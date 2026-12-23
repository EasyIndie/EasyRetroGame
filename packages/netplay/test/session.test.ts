import { describe, expect, it } from 'vitest'
import { createMockEmulator, type Emulator } from '@erg/emulator-core'
import { buildTestRom } from '@erg/emulator-core/tools/test-rom'
import { createLoopbackPair } from '@erg/transport-loopback'
import { NetplaySession, describeSession } from '../src/session.ts'
import { PROTOCOL_VERSION } from '@erg/protocol'
import type { NetplaySnapshot } from '../src/session.ts'

const ROM = buildTestRom()

/** 两套 mock 内核 + 一条 loopback 直连，模拟"同机双人"的确定性链路 */
function createPair(options: { players?: 1 | 2; hashInterval?: number; resyncAuthority?: boolean } = {}) {
  const pair = createLoopbackPair()
  const emulatorA = createMockEmulator()
  const emulatorB = createMockEmulator()
  emulatorA.loadRom(ROM)
  emulatorB.loadRom(ROM)

  const scriptA = (frame: number) => ((frame * 7919) % 97 < 40 ? 0b1000_0001 : 0)
  const scriptB = (frame: number) => ((frame * 1049) % 89 < 25 ? 0b0001_0010 : 0)

  const desyncs: Array<{ frame: number }> = []

  const sessionA: NetplaySession = new NetplaySession({
    emulator: emulatorA,
    transport: pair.a,
    localSlot: 0,
    players: options.players ?? 2,
    coreBuildId: 'mock',
    inputDelay: 3,
    hashInterval: options.hashInterval ?? 30,
    ...(options.resyncAuthority ? { resyncAuthority: true } : {}),
    readInput: (): number => scriptA(sessionA.engine.frame),
    onDesync: (info) => desyncs.push(info),
  })
  const sessionB: NetplaySession = new NetplaySession({
    emulator: emulatorB,
    transport: pair.b,
    localSlot: 1,
    players: options.players ?? 2,
    coreBuildId: 'mock',
    inputDelay: 3,
    hashInterval: options.hashInterval ?? 30,
    readInput: (): number => scriptB(sessionB.engine.frame),
    onDesync: (info) => desyncs.push(info),
  })

  return { sessionA, sessionB, emulatorA, emulatorB, desyncs }
}

describe('netplay session · loopback', () => {
  it('900 帧双向推进，帧号一致且无 desync', () => {
    const { sessionA, sessionB, desyncs } = createPair()
    for (let index = 0; index < 1200; index += 1) {
      sessionA.pump()
      sessionB.pump()
    }
    const a = sessionA.snapshot()
    const b = sessionB.snapshot()
    expect(a.frame).toBeGreaterThan(800)
    // loopback 是同步投递，两端的 pump 次数相同但推进速率会有 1~2 帧的相位差（正常）
    expect(Math.abs(a.frame - b.frame)).toBeLessThanOrEqual(3)
    expect(desyncs).toHaveLength(0)
    expect(a.desyncs + b.desyncs).toBe(0)
    expect(a.hashesSent).toBeGreaterThan(10)
    expect(b.hashesReceived).toBeGreaterThan(10)
    sessionA.dispose()
    sessionB.dispose()
  })

  it('推进到相同帧号时，双端内核状态摘要完全相同', () => {
    const { sessionA, sessionB } = createPair()
    // 只推进落后的那一边，直到两端帧号相同（避免"帧号不同却比较状态"的假失败）
    for (let guard = 0; guard < 2000 && sessionA.engine.frame !== sessionB.engine.frame; guard += 1) {
      if (sessionA.engine.frame < sessionB.engine.frame) sessionA.pump()
      else sessionB.pump()
    }
    expect(sessionA.engine.frame).toBe(sessionB.engine.frame)
    expect(sessionA.computeStateHash()).toBe(sessionB.computeStateHash())
    sessionA.dispose()
    sessionB.dispose()
  })

  it('对端暂停时本地也暂停（避免一方独自推进）', () => {
    const { sessionA, sessionB } = createPair()
    for (let index = 0; index < 60; index += 1) {
      sessionA.pump()
      sessionB.pump()
    }
    sessionB.setPaused(true)
    const frameBefore = sessionA.engine.frame
    for (let index = 0; index < 30; index += 1) sessionA.pump()
    expect(sessionA.isPaused).toBe(true)
    expect(sessionA.snapshot().remotePaused).toBe(true)
    expect(sessionA.engine.frame).toBe(frameBefore)
    sessionB.setPaused(false)
    for (let index = 0; index < 30; index += 1) {
      sessionA.pump()
      sessionB.pump()
    }
    expect(sessionA.engine.frame).toBeGreaterThan(frameBefore)
    sessionA.dispose()
    sessionB.dispose()
  })

  it('后台暂停会把原因同步给对端', () => {
    const { sessionA, sessionB } = createPair()
    sessionB.setPaused(true, 'background')
    expect(sessionA.snapshot().remotePausedByBackground).toBe(true)
    expect(describeSession(sessionA.snapshot())).toContain('对方浏览器在后台')
    sessionB.setPaused(false, 'background')
    expect(sessionA.snapshot().remotePaused).toBe(false)
    sessionA.dispose()
    sessionB.dispose()
  })

  it('快照包含可展示的指标', () => {
    const { sessionA, sessionB } = createPair()
    for (let index = 0; index < 120; index += 1) {
      sessionA.pump()
      sessionB.pump()
    }
    const snapshot = sessionA.snapshot()
    expect(snapshot.inputDelay).toBeGreaterThanOrEqual(2)
    expect(snapshot.stallRatio).toBeGreaterThanOrEqual(0)
    expect(snapshot.stallRatio).toBeLessThanOrEqual(1)
    expect(describeSession(snapshot)).toContain('同步')
    sessionA.dispose()
    sessionB.dispose()
  })

  it('rollback 模式：loopback 下双方同步推进且 desync=0', () => {
    const pair = createLoopbackPair()
    const emulatorA = createMockEmulator()
    const emulatorB = createMockEmulator()
    emulatorA.loadRom(ROM)
    emulatorB.loadRom(ROM)
    const sessionA = new NetplaySession({
      emulator: emulatorA,
      transport: pair.a,
      localSlot: 0,
      players: 2,
      coreBuildId: 'mock',
      rollback: true,
      readInput: () => 0b1,
    })
    const sessionB = new NetplaySession({
      emulator: emulatorB,
      transport: pair.b,
      localSlot: 1,
      players: 2,
      coreBuildId: 'mock',
      rollback: true,
      readInput: () => 0b10,
    })
    for (let index = 0; index < 120; index += 1) {
      sessionA.pump()
      sessionB.pump()
    }
    expect(sessionA.snapshot().frame).toBeGreaterThan(100)
    expect(sessionA.snapshot().desyncs).toBe(0)
    expect(sessionB.snapshot().desyncs).toBe(0)
    // 回滚模式没有锁步输入延迟
    expect(sessionA.snapshot().inputDelay).toBe(0)
    sessionA.dispose()
    sessionB.dispose()
  })

  it('断线重连后受邀方可主动请求快照追帧', () => {
    const pair = createLoopbackPair()
    const emulatorA = createMockEmulator()
    const emulatorB = createMockEmulator()
    emulatorA.loadRom(ROM)
    emulatorB.loadRom(ROM)
    const sessionA = new NetplaySession({
      emulator: emulatorA,
      transport: pair.a,
      localSlot: 0,
      players: 2,
      coreBuildId: 'mock',
      resyncAuthority: true,
      readInput: () => 0,
    })
    const sessionB = new NetplaySession({
      emulator: emulatorB,
      transport: pair.b,
      localSlot: 1,
      players: 2,
      coreBuildId: 'mock',
      readInput: () => 0,
    })
    for (let index = 0; index < 30; index += 1) {
      sessionA.pump()
      sessionB.pump()
    }
    // 受邀方请求追帧 → 房主回快照 → 受邀方应用并计数
    sessionB.requestSnapshot()
    expect(sessionA.snapshot().resyncs).toBe(1)
    expect(sessionB.snapshot().resyncs).toBe(1)
    sessionA.dispose()
    sessionB.dispose()
  })

  it('房主重开游戏：两端回到第 0 帧重新推进且无 desync', () => {
    const { sessionA, sessionB, desyncs } = createPair({ resyncAuthority: true })
    for (let index = 0; index < 180; index += 1) {
      sessionA.pump()
      sessionB.pump()
    }
    expect(sessionA.snapshot().frame).toBeGreaterThan(120)
    expect(sessionB.snapshot().frame).toBeGreaterThan(120)

    sessionA.restartMatch()
    // 重开后两端的帧号都归零（不以重开前的大帧号继续）
    expect(sessionA.snapshot().frame).toBe(0)
    expect(sessionB.snapshot().frame).toBe(0)

    for (let index = 0; index < 240; index += 1) {
      sessionA.pump()
      sessionB.pump()
    }
    expect(sessionA.snapshot().frame).toBeGreaterThan(150)
    expect(sessionB.snapshot().frame).toBeGreaterThan(150)
    expect(Math.abs(sessionA.snapshot().frame - sessionB.snapshot().frame)).toBeLessThanOrEqual(3)
    expect(desyncs).toHaveLength(0)
    sessionA.dispose()
    sessionB.dispose()
  })

  it('受邀方请求快照追帧时，受邀方一侧也能作为状态来源（房主刷新后恢复）', () => {
    const pair = createLoopbackPair()
    const emulatorA = createMockEmulator()
    const emulatorB = createMockEmulator()
    emulatorA.loadRom(ROM)
    emulatorB.loadRom(ROM)
    // B 是老成员（保留进度），A 是刷新后的新会话（从 0 帧开始、带 resyncAuthority）
    const sessionB = new NetplaySession({
      emulator: emulatorB,
      transport: pair.b,
      localSlot: 1,
      players: 2,
      coreBuildId: 'mock',
      inputDelay: 3,
      resyncAuthority: false,
      readInput: () => 0,
    })
    // 先让旧 A 与 B 跑一段拿到进度，然后丢弃旧 A（模拟房主刷新丢了会话）
    const sessionAOld = new NetplaySession({
      emulator: emulatorA,
      transport: pair.a,
      localSlot: 0,
      players: 2,
      coreBuildId: 'mock',
      inputDelay: 3,
      resyncAuthority: true,
      readInput: () => 0,
    })
    for (let index = 0; index < 120; index += 1) {
      sessionAOld.pump()
      sessionB.pump()
    }
    const frameBefore = sessionB.snapshot().frame
    expect(frameBefore).toBeGreaterThan(80)
    sessionAOld.dispose()
    sessionB.dispose()

    // 刷新后的房主：全新内核 + 从 0 帧开始，主动向还在场的受邀方请求快照
    const freshPair = createLoopbackPair()
    const emulatorFresh = createMockEmulator()
    emulatorFresh.loadRom(ROM)
    const sessionAFresh = new NetplaySession({
      emulator: emulatorFresh,
      transport: freshPair.a,
      localSlot: 0,
      players: 2,
      coreBuildId: 'mock',
      inputDelay: 3,
      resyncAuthority: true,
      readInput: () => 0,
    })
    // 把 B 重新挂到 freshPair.b 上模拟重连后的传输（同一内核状态）
    const sessionBReconnected = new NetplaySession({
      emulator: emulatorB,
      transport: freshPair.b,
      localSlot: 1,
      players: 2,
      coreBuildId: 'mock',
      inputDelay: 3,
      startFrame: frameBefore,
      readInput: () => 0,
    })
    sessionAFresh.requestSnapshot()
    expect(sessionAFresh.snapshot().resyncs).toBe(1)
    expect(sessionAFresh.snapshot().frame).toBe(frameBefore)
    expect(sessionBReconnected.snapshot().resyncs).toBeGreaterThan(0)
    sessionAFresh.dispose()
    sessionBReconnected.dispose()
  })

  it('双方都保留状态重连：房主首份快照丢了，受邀方再请求一次仍能对齐推进', () => {
    const pair = createLoopbackPair()
    const emulatorA = createMockEmulator()
    const emulatorB = createMockEmulator()
    emulatorA.loadRom(ROM)
    emulatorB.loadRom(ROM)
    const oldA = new NetplaySession({
      emulator: emulatorA,
      transport: pair.a,
      localSlot: 0,
      players: 2,
      coreBuildId: 'mock',
      inputDelay: 3,
      resyncAuthority: true,
      readInput: () => 0,
    })
    const oldB = new NetplaySession({
      emulator: emulatorB,
      transport: pair.b,
      localSlot: 1,
      players: 2,
      coreBuildId: 'mock',
      inputDelay: 3,
      readInput: () => 0,
    })
    for (let index = 0; index < 120; index += 1) {
      oldA.pump()
      oldB.pump()
    }
    // 让两端恢复时的帧号本来就不一致（锁步预填允许少量领先）
    for (let index = 0; index < 3; index += 1) oldA.pump()
    const frameA = oldA.snapshot().frame
    const frameB = oldB.snapshot().frame
    expect(frameA).toBeGreaterThan(frameB)
    const stateA = emulatorA.serialize()
    const stateB = emulatorB.serialize()
    oldA.dispose()
    oldB.dispose()

    const pair2 = createLoopbackPair()
    const emulatorA2 = createMockEmulator()
    const emulatorB2 = createMockEmulator()
    emulatorA2.loadRom(ROM)
    emulatorB2.loadRom(ROM)
    emulatorA2.deserialize(stateA)
    emulatorB2.deserialize(stateB)
    const newA = new NetplaySession({
      emulator: emulatorA2,
      transport: pair2.a,
      localSlot: 0,
      players: 2,
      coreBuildId: 'mock',
      inputDelay: 3,
      startFrame: frameA,
      resyncAuthority: true,
      readInput: () => 0,
    })
    // 房主先推的快照落在对端会话还没建立时（丢失）
    newA.pushSnapshot()
    for (let index = 0; index < 20; index += 1) newA.pump()
    const newB = new NetplaySession({
      emulator: emulatorB2,
      transport: pair2.b,
      localSlot: 1,
      players: 2,
      coreBuildId: 'mock',
      inputDelay: 3,
      startFrame: frameB,
      readInput: () => 0,
    })
    // 受邀方重建后主动再请求快照，必须把两端拉回同一帧
    newB.requestSnapshot()
    for (let index = 0; index < 120; index += 1) {
      newA.pump()
      newB.pump()
    }
    expect(newA.snapshot().frame).toBeGreaterThan(frameA + 60)
    expect(Math.abs(newA.snapshot().frame - newB.snapshot().frame)).toBeLessThanOrEqual(3)
    expect(newA.snapshot().desyncs + newB.snapshot().desyncs).toBe(0)
    newA.dispose()
    newB.dispose()
  })

  it('房主刷新后发来的 frame=0 快照不会把对局中的受邀方倒退回开局', () => {
    const pair = createLoopbackPair()
    const emulatorA = createMockEmulator()
    const emulatorB = createMockEmulator()
    emulatorA.loadRom(ROM)
    emulatorB.loadRom(ROM)
    const host = new NetplaySession({
      emulator: emulatorA,
      transport: pair.a,
      localSlot: 0,
      players: 2,
      coreBuildId: 'mock',
      inputDelay: 3,
      readInput: () => 0,
    })
    const guest = new NetplaySession({
      emulator: emulatorB,
      transport: pair.b,
      localSlot: 1,
      players: 2,
      coreBuildId: 'mock',
      inputDelay: 3,
      readInput: () => 0,
    })
    for (let index = 0; index < 200; index += 1) {
      host.pump()
      guest.pump()
    }
    const before = guest.snapshot().frame
    expect(before).toBeGreaterThan(150)
    const fresh = createMockEmulator()
    fresh.loadRom(ROM)
    const base64State = Buffer.from(fresh.serialize()).toString('base64')
    pair.b.send(JSON.stringify({ t: 'snapshot', v: PROTOCOL_VERSION, frame: 0, state: base64State }))
    expect(guest.snapshot().frame).toBe(before)
    host.dispose()
    guest.dispose()
  })

  it('desync 后房主发快照、受邀方自动恢复（resyncAuthority）', () => {
    const pair = createLoopbackPair()
    const emulatorA = createMockEmulator()
    const emulatorB = createMockEmulator()
    emulatorA.loadRom(ROM)
    emulatorB.loadRom(ROM)
    const sessionA = new NetplaySession({
      emulator: emulatorA,
      transport: pair.a,
      localSlot: 0,
      players: 2,
      coreBuildId: 'mock',
      hashInterval: 60,
      resyncAuthority: true,
      readInput: () => 0,
    })
    const sessionB = new NetplaySession({
      emulator: emulatorB,
      transport: pair.b,
      localSlot: 1,
      players: 2,
      coreBuildId: 'mock',
      hashInterval: 60,
      readInput: () => 0,
    })

    // 先跑一段保持同步
    for (let index = 0; index < 120; index += 1) {
      sessionA.pump()
      sessionB.pump()
    }
    expect(sessionA.snapshot().desyncs).toBe(0)

    // 人为让 B 内核跑偏：篡改其内部帧号（合法魔数，但帧号不同 → 摘要不同）
    const corrupted = emulatorB.serialize()
    new DataView(corrupted.buffer).setUint32(4, 999_999)
    emulatorB.deserialize(corrupted)

    // 继续跑，直到下一次 hash 比对触发 desync → 房主发快照 → B 恢复
    for (let index = 0; index < 200; index += 1) {
      sessionA.pump()
      sessionB.pump()
    }

    expect(sessionA.snapshot().desyncs).toBeGreaterThan(0)
    expect(sessionA.snapshot().resyncs).toBeGreaterThan(0)
    expect(sessionB.snapshot().resyncs).toBeGreaterThan(0)
    // 恢复后 B 的帧号被房主快照覆盖，不再是被篡改的 999999
    expect(new DataView(emulatorB.serialize().buffer).getUint32(4)).not.toBe(999_999)

    sessionA.dispose()
    sessionB.dispose()
  })

  it('收到未来帧的 delay 后，双方协商的延迟在该帧生效', () => {
    const { sessionA, sessionB } = createPair()
    const frame = sessionA.engine.frame + 20
    sessionA['transport'].send(JSON.stringify({ t: 'delay', v: PROTOCOL_VERSION, frame, inputDelay: 5 }))
    for (let index = 0; index < 80; index += 1) {
      sessionA.pump()
      sessionB.pump()
    }
    expect(sessionB.snapshot().inputDelay).toBe(5)
    // A 没有收到自己的 delay，仍使用原值；真实房主会同时给自己挂 pendingDelay
    expect(sessionA.snapshot().inputDelay).toBe(3)
    sessionA.dispose()
    sessionB.dispose()
  })

  it('过期或降低延迟的 delay 消息会被忽略', () => {
    const { sessionA, sessionB } = createPair()
    sessionA['transport'].send(JSON.stringify({ t: 'delay', v: PROTOCOL_VERSION, frame: 0, inputDelay: 2 }))
    sessionA['transport'].send(JSON.stringify({ t: 'delay', v: PROTOCOL_VERSION, frame: 500, inputDelay: 2 }))
    for (let index = 0; index < 20; index += 1) {
      sessionA.pump()
      sessionB.pump()
    }
    expect(sessionB.snapshot().inputDelay).toBe(3)
    sessionA.dispose()
    sessionB.dispose()
  })

  it('非法消息被忽略而不是崩溃', () => {
    const { sessionA, sessionB } = createPair()
    // 直接向 A 的传输层灌垃圾
    sessionB['transport'].send('not json')
    sessionB['transport'].send(JSON.stringify({ t: 'input', v: 999 }))
    expect(() => sessionA.pump()).not.toThrow()
    sessionA.dispose()
    sessionB.dispose()
  })
})

describe('netplay session · 启动窗口', () => {
  it('session 构造前先到的输入可以回放，不会永久卡在开局', () => {
    const pair = createLoopbackPair()
    const emulatorA = createMockEmulator()
    const emulatorB = createMockEmulator()
    emulatorA.loadRom(ROM)
    emulatorB.loadRom(ROM)

    // 在 B 的 session 还没构造时，先截获 A 的预填输入（真实链路里这段窗口是
    // P2P 建链后的 ROM 直传 + 内核加载，消息会直接到 transport，但没人接）。
    const early: string[] = []
    const offEarly = pair.b.onMessage((raw) => early.push(raw))
    const sessionA = new NetplaySession({
      emulator: emulatorA,
      transport: pair.a,
      localSlot: 0,
      players: 2,
      coreBuildId: 'mock',
      inputDelay: 2,
      hashInterval: 1000,
      readInput: () => 0,
    })
    offEarly()
    expect(early.length).toBeGreaterThan(0)

    const sessionB = new NetplaySession({
      emulator: emulatorB,
      transport: pair.b,
      localSlot: 1,
      players: 2,
      coreBuildId: 'mock',
      inputDelay: 2,
      hashInterval: 1000,
      readInput: () => 0,
    })
    // 模拟 NetplayView：构造后、开始 pump 前把缓存消息按顺序回放。
    for (const raw of early) sessionB.receiveRaw(raw)

    for (let index = 0; index < 120; index += 1) {
      sessionA.pump()
      sessionB.pump()
    }
    expect(sessionA.engine.frame).toBeGreaterThan(60)
    expect(sessionB.engine.frame).toBeGreaterThan(60)
    sessionA.dispose()
    sessionB.dispose()
  })
})

describe('netplay session · 单人模式', () => {
  it('单人不需要对端输入即可推进', () => {
    const emulator: Emulator = createMockEmulator()
    emulator.loadRom(ROM)
    const pair = createLoopbackPair()
    const session = new NetplaySession({
      emulator,
      transport: pair.a,
      localSlot: 0,
      players: 1,
      coreBuildId: 'mock',
      inputDelay: 2,
      readInput: () => 0b0000_0001,
    })
    for (let index = 0; index < 100; index += 1) expect(session.pump()).toBe(true)
    expect(session.snapshot().frame).toBeGreaterThanOrEqual(100)
    session.dispose()
  })
})

describe('netplay quality · 等待窗口', () => {
  it('只报告自上次取数以来最长的一次等待，不会把开局累计值带进稳态', async () => {
    const emulator = createMockEmulator()
    emulator.loadRom(ROM)
    const session = new NetplaySession({
      emulator,
      transport: {
        kind: 'loopback',
        send: () => {},
        onMessage: () => () => {},
        close: () => {},
      },
      localSlot: 0,
      players: 2,
      coreBuildId: 'mock',
      inputDelay: 2,
      readInput: () => 0,
    })
    expect(session.pump()).toBe(false)
    await new Promise((resolve) => setTimeout(resolve, 15))
    session.engine.receiveInput({
      frame: 0,
      slot: 1,
      samples: [
        [0, 0],
        [1, 0],
      ],
    })
    expect(session.pump()).toBe(true)
    expect(session.takeRecentMaxStallMs()).toBeGreaterThanOrEqual(10)
    expect(session.takeRecentMaxStallMs()).toBe(0)
    session.dispose()
  })
})

describe('describeSession · 状态文案', () => {
  const base: NetplaySnapshot = {
    frame: 100,
    fps: 60,
    inputDelay: 2,
    waiting: false,
    stallRatio: 0,
    desyncs: 0,
    resends: 0,
    resyncs: 0,
    rollbacks: 0,
    hashesSent: 1,
    hashesReceived: 1,
    rttMs: 20,
    jitterMs: 2,
    stallTicks: 0,
    maxStallMs: 0,
    simulatedFrames: 100,
    remotePaused: false,
    remotePausedByBackground: false,
  }

  it('对方浏览器切到后台时给出可理解的原因，而不是归为网络问题', () => {
    expect(describeSession({ ...base, remotePaused: true, remotePausedByBackground: true })).toContain(
      '对方浏览器在后台',
    )
    expect(describeSession({ ...base, remotePaused: true })).toContain('对方暂停了')
  })

  it('desync 优先提示', () => {
    expect(describeSession({ ...base, desyncs: 2 })).toContain('不同步')
  })

  it('少量等待不算问题（4% 卡顿时显示同步正常）', () => {
    expect(describeSession({ ...base, waiting: true, stallRatio: 0.04 })).toBe('同步正常')
  })

  it('卡顿分级：文案要说清"是什么问题 + 可以怎么办"', () => {
    expect(describeSession({ ...base, stallRatio: 0.15 })).toContain('偶尔要等对方')
    expect(describeSession({ ...base, stallRatio: 0.5 })).toContain('网络不稳')
    // 严重卡顿时给出可行动作，而不是只报数字
    expect(describeSession({ ...base, stallRatio: 0.5 })).toMatch(/路由器|中继/)
    // 不同步时建议重开，而不是让玩家盯着"不同步 1 次"猜
    expect(describeSession({ ...base, desyncs: 1 })).toContain('重开一局')
  })
})

describe('卡顿率是滑动窗口（不会让开局抖动长期挂在状态条上）', () => {
  it('早期空转会被挤出窗口，长时间运行后卡顿率保持低位', () => {
    const { sessionA, sessionB } = createPair()
    for (let index = 0; index < 600; index += 1) {
      sessionA.pump()
      sessionB.pump()
    }
    // 跑满窗口后卡顿率应很低；累计口径会把开局那几帧的空转永久计入
    expect(sessionA.snapshot().stallRatio).toBeLessThan(0.2)
  })
})

describe('观战会话', () => {
  it('观战者不发送输入，但与玩家推进到同一帧、同一状态摘要', async () => {
    // 玩家会话：mock 内核 + loopback 传输；观战会话：另一个 mock 内核 + 另一端
    const hostEmulator = createMockEmulator()
    const spectatorEmulator = createMockEmulator()
    hostEmulator.loadRom(ROM)
    spectatorEmulator.loadRom(ROM)

    const pair = createLoopbackPair()
    const hostSide = pair.a
    const spectatorSide = pair.b
    const host = new NetplaySession({
      emulator: hostEmulator,
      transport: hostSide,
      localSlot: 0,
      players: 2,
      coreBuildId: 'mock',
      inputDelay: 4,
      readInput: () => 0,
    })
    const spectator = new NetplaySession({
      emulator: spectatorEmulator,
      transport: spectatorSide,
      localSlot: 0,
      players: 2,
      coreBuildId: 'mock',
      inputDelay: 4,
      role: 'spectator',
      // 观战者不传 readInput：它没有自己的输入
    })

    // 一个"隐形"的第二玩家：直接把手柄输入喂给两端（相当于房主转发过来的包）
    for (let frame = 0; frame < 40; frame += 1) {
      host.engine.receiveInput({ frame, slot: 1, samples: [[frame, 0]] })
      // 观战端拿到的就是两个玩家的原始输入包
      spectator.engine.receiveInput({ frame, slot: 0, samples: [[frame, 0]] })
      spectator.engine.receiveInput({ frame, slot: 1, samples: [[frame, 0]] })
      host.pump()
      spectator.pump()
    }

    expect(spectator.snapshot().frame).toBe(host.snapshot().frame)
    // 同帧 + 同内核 + 同输入 → 状态摘要必须一致（否则观众画面会慢慢跑偏）
    expect(spectator.computeStateHash()).toBe(host.computeStateHash())

    host.dispose()
    spectator.dispose()
  })
})
