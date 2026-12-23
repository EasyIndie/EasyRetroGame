import { describe, expect, it } from 'vitest'
import type { PeerSummary, RoomMessage } from '@erg/protocol'
import {
  PEER_GRACE_MS,
  applyBye,
  applyReject,
  applyRoom,
  applyStart,
  beginJoin,
  blendRtt,
  inviteLink,
  isLocalOnlyUrl,
  phaseForRoom,
  resetForLeave,
} from '../src/netplay/lobby-state.ts'

/**
 * 大厅状态机（纯函数）。
 *
 * 这些断言以前只能靠"起两个浏览器 + 信令服务"的 e2e 去覆盖，而那条 e2e 默认被 skip，
 * 于是"准备状态看不见""阶段推导错"这类问题只能靠人肉点。现在可以在 node 里秒级验证。
 */

const invite = { romSha1: 'a'.repeat(40), romName: 'contra.nes' }

const peer = (peerId: string, displayName = peerId): PeerSummary => ({
  peerId,
  displayName,
  romSha1: 'a'.repeat(40),
  coreId: 'quicknes',
  coreBuildId: 'build',
})

const baseState = () => ({
  phase: 'idle' as const,
  roomCode: '',
  peerId: '',
  slot: null,
  slots: {},
  isHost: false,
  host: '',
  peers: [],
  message: undefined,
  inviteUrl: '',
  rttMs: 0,
  ready: {},
  selfReady: false,
  peerReady: false,
  start: undefined,
  target: undefined,
  roles: {},
  isSpectator: false,
})

const room = (overrides: Partial<RoomMessage>): RoomMessage => ({
  t: 'room',
  v: 1,
  room: 'ABC123',
  you: 'p1',
  host: 'p1',
  peers: [peer('p1')],
  state: 'waiting',
  slots: { p1: 0 },
  ready: { p1: false },
  ...overrides,
})

describe('阶段推导', () => {
  it('一个人在大厅：waiting（不是 ready）', () => {
    expect(phaseForRoom({ state: 'waiting', peers: [peer('p1')] })).toBe('waiting')
  })

  it('两个人到齐但都没准备：ready（可开始准备），不是 starting', () => {
    // 曾经把 peers>=2 也算成"已准备"，导致大厅看不出谁准备了
    expect(phaseForRoom({ state: 'waiting', peers: [peer('p1'), peer('p2')] })).toBe('ready')
  })

  it('服务端说 playing：starting', () => {
    expect(phaseForRoom({ state: 'playing', peers: [peer('p1'), peer('p2')] })).toBe('starting')
  })
})

describe('applyRoom', () => {
  it('房主判定、槽位、邀请链接都按房间快照更新', () => {
    const next = applyRoom(baseState(), room({}), invite)
    expect(next.phase).toBe('waiting')
    expect(next.roomCode).toBe('ABC123')
    expect(next.isHost).toBe(true)
    expect(next.slot).toBe(0)
    expect(next.inviteUrl).toContain('room=ABC123')
    expect(next.inviteUrl).toContain(`rom=${'a'.repeat(40)}`)
    expect(next.inviteUrl).toContain('name=contra.nes')
  })

  it('房间目标游戏：以服务端快照为准，邀请链接/二维码跟着换（否则后来扫码的人拿到过期指纹）', () => {
    const next = applyRoom(
      baseState(),
      room({
        target: { romSha1: 'b'.repeat(40), romName: 'DABG' },
      }),
      invite,
    )
    expect(next.target?.romSha1).toBe('b'.repeat(40))
    expect(next.inviteUrl).toContain(`rom=${'b'.repeat(40)}`)

    // 链接里的名字也要跟着换，不然对方看到的还是旧游戏名
    expect(next.inviteUrl).toContain('name=DABG')
  })

  it('服务端没给目标时保留上一份（旧服务端/字段缺失不该把目标清空）', () => {
    const withTarget = applyRoom(
      baseState(),
      room({ target: { romSha1: 'c'.repeat(40), romName: 'X' } }),
      invite,
    )
    const next = applyRoom(withTarget, room({}), invite)
    expect(next.target?.romSha1).toBe('c'.repeat(40))
  })

  it('受邀方不是房主', () => {
    const next = applyRoom(baseState(), room({ you: 'p2', host: 'p1', slots: { p1: 0, p2: 1 } }), invite)
    expect(next.isHost).toBe(false)
    expect(next.slot).toBe(1)
  })

  it('自己的准备状态与"对端是否已准备"分别推导（两人不能混成一个字段）', () => {
    const bothWaiting = applyRoom(
      baseState(),
      room({ peers: [peer('p1'), peer('p2')], slots: { p1: 0, p2: 1 }, ready: { p1: false, p2: false } }),
      invite,
    )
    expect(bothWaiting.selfReady).toBe(false)
    expect(bothWaiting.peerReady).toBe(false)

    const peerReady = applyRoom(
      baseState(),
      room({ peers: [peer('p1'), peer('p2')], slots: { p1: 0, p2: 1 }, ready: { p1: false, p2: true } }),
      invite,
    )
    expect(peerReady.selfReady).toBe(false)
    expect(peerReady.peerReady).toBe(true)

    const selfReady = applyRoom(
      baseState(),
      room({ peers: [peer('p1'), peer('p2')], slots: { p1: 0, p2: 1 }, ready: { p1: true, p2: false } }),
      invite,
    )
    expect(selfReady.selfReady).toBe(true)
    expect(selfReady.peerReady).toBe(false)
  })

  it('收到房间快照会清掉旧的错误提示', () => {
    const next = applyRoom({ ...baseState(), message: '信令连接异常' }, room({}), invite)
    expect(next.message).toBeUndefined()
  })
})

describe('RTT 平滑', () => {
  it('第一次采样直接采用（0 不会把结果永远压住）', () => {
    expect(blendRtt(0, 40)).toBe(40)
  })

  it('之后按 0.7/0.3 平滑，且取整', () => {
    expect(blendRtt(100, 200)).toBe(130)
    expect(blendRtt(100, 0)).toBe(70)
  })
})

describe('离开 / 拒绝 / 对端离开', () => {
  it('离开后回到干净状态，但保留房间码方便再进', () => {
    const inRoom = applyRoom(
      baseState(),
      room({ peers: [peer('p1'), peer('p2')], ready: { p1: true, p2: true } }),
      invite,
    )
    const left = resetForLeave(inRoom)
    expect(left.phase).toBe('idle')
    expect(left.roomCode).toBe('ABC123')
    expect(left.peers).toEqual([])
    expect(left.ready).toEqual({})
    expect(left.selfReady).toBe(false)
    expect(left.start).toBeUndefined()
    expect(left.peerLeft).toBe(false)
  })

  it('被拒绝时进入 error 且带上 code', () => {
    const next = applyReject(baseState(), 'rom', '双方 ROM 不一致')
    expect(next.phase).toBe('error')
    expect(next.message).toBe('双方 ROM 不一致（rom）')
  })

  it('主动离开：从 peers 里移除，给一句中性提示，不进入掉线宽限', () => {
    const inRoom = applyRoom(baseState(), room({ peers: [peer('p1'), peer('p2')] }), invite)
    const after = applyBye(inRoom, 'p2', 'left')
    expect(after.peers.map((item) => item.peerId)).toEqual(['p1'])
    expect(after.message).toBe('对方已离开房间')
    expect(after.peerLostAt).toBeNull()
    expect(after.peerLeft).toBe(true)
  })

  it('异常断开：不立刻报错，而是进入 10 秒宽限（记时间戳）', () => {
    const inRoom = applyRoom(baseState(), room({ peers: [peer('p1'), peer('p2')] }), invite)
    const dropped = applyBye(inRoom, 'p2', 'network', 1_000)
    expect(dropped.message).toBeUndefined()
    expect(dropped.peerLostAt).toBe(1_000)
    expect(dropped.peerLeft).toBe(false)
  })

  it('宽限期内对方回来：房间快照把掉线标记清掉', () => {
    const inRoom = applyRoom(baseState(), room({ peers: [peer('p1'), peer('p2')] }), invite)
    const dropped = applyBye(inRoom, 'p2', 'network', 1_000)
    const back = applyRoom(dropped, room({ peers: [peer('p1'), peer('p2')] }), invite)
    expect(back.peerLostAt).toBeNull()
    expect(back.peerLeft).toBe(false)
  })

  it('宽限期常量是 10 秒（产品承诺，不是随手写的数）', () => {
    expect(PEER_GRACE_MS).toBe(10_000)
  })

  it('开局后阶段变成 starting 并保存参数', () => {
    const next = applyStart(baseState(), { startFrame: 0, inputDelay: 4, players: 2 })
    expect(next.phase).toBe('starting')
    expect(next.start?.inputDelay).toBe(4)
  })
})

describe('断线恢复事件（resumeSeq / needsCatchUp）', () => {
  const twoPeers = [peer('p1'), peer('p2')]

  it('初次开局（服务端只发 ready 再发 start）：不触发恢复事件', () => {
    const readyRoom = applyRoom(
      baseState(),
      room({ peers: twoPeers, state: 'ready', slots: { p1: 0, p2: 1 }, ready: { p1: true, p2: true } }),
      invite,
    )
    const started = applyStart(readyRoom, { startFrame: 0, inputDelay: 4, players: 2 })
    expect(started.resumeSeq ?? 0).toBe(0)
    expect(started.needsCatchUp).not.toBe(true)
  })

  it('对局中对方掉线再回来：playingActive 从 false -> true 触发一次恢复事件', () => {
    const started = applyStart(applyRoom(baseState(), room({ peers: twoPeers, state: 'ready' }), invite), {
      startFrame: 0,
      inputDelay: 4,
      players: 2,
    })
    // 对端掉线 → 服务端广播只剩 1 人（state 仍 playing）→ 回来变成 2 人
    const lost = applyRoom(started, room({ peers: [peer('p1')], state: 'playing' }), invite)
    expect(lost.playingActive).toBe(false)
    expect(lost.resumeSeq ?? 0).toBe(0)
    const back = applyRoom(lost, room({ peers: twoPeers, state: 'playing' }), invite)
    expect(back.playingActive).toBe(true)
    expect(back.resumeSeq ?? 0).toBe(1)
    // 老成员本地有状态（start 还在），不需要向对端要快照
    expect(back.needsCatchUp).toBe(false)
    // 同一批重复广播不重复触发
    const again = applyRoom(back, room({ peers: twoPeers, state: 'playing' }), invite)
    expect(again.resumeSeq ?? 0).toBe(1)
  })

  it('刷新/新进已开局房间：触发恢复事件且需要追帧（start 还没有）', () => {
    const fresh = applyRoom(
      baseState(),
      room({ peers: twoPeers, state: 'playing', slots: { p1: 0, p2: 1 } }),
      invite,
    )
    expect(fresh.resumeSeq ?? 0).toBe(1)
    expect(fresh.needsCatchUp).toBe(true)
    // 随后收到补发的 start，不应把追帧标记清掉
    const started = applyStart(fresh, { startFrame: 0, inputDelay: 4, players: 2 })
    expect(started.needsCatchUp).toBe(true)
  })

  it('主动离开重置恢复状态，重新进房时重新需要追帧', () => {
    const fresh = applyRoom(baseState(), room({ peers: twoPeers, state: 'playing' }), invite)
    const left = resetForLeave(fresh)
    expect(left.resumeSeq ?? 0).toBe(0)
    expect(left.playingActive).toBe(false)
    expect(left.needsCatchUp).toBe(false)
  })
})

describe('建房/加入', () => {
  it('先进入 connecting（真正进房间等服务端快照，不本地假装已就绪）', () => {
    const next = beginJoin(baseState(), 'ABC123', true, inviteLink('ABC123', invite.romSha1))
    expect(next.phase).toBe('connecting')
    expect(next.roomCode).toBe('ABC123')
    expect(next.isHost).toBe(true)
  })
})

describe('邀请链接', () => {
  it('只带房间码、指纹与文件名，不带任何内容', () => {
    const url = inviteLink('ABC123', 'b'.repeat(40), 'Contra.nes')
    const params = new URLSearchParams(url.split('?')[1] ?? '')
    expect(params.get('room')).toBe('ABC123')
    expect(params.get('rom')).toBe('b'.repeat(40))
    expect(params.get('name')).toBe('Contra.nes')
    // 参数只有这 3 个：多一点都可能是在往外带东西
    expect([...params.keys()].sort()).toEqual(['name', 'rom', 'room'])
  })
})

describe('邀请链接是否只有本机能访问', () => {
  it('localhost / 127.0.0.1 / ::1 算"只有本机"（手机扫码打不开，需要提示）', () => {
    expect(isLocalOnlyUrl('http://localhost:5173/?room=ABC234')).toBe(true)
    expect(isLocalOnlyUrl('http://127.0.0.1:5173/?room=ABC234')).toBe(true)
    expect(isLocalOnlyUrl('https://[::1]:4173/?room=ABC234')).toBe(true)
  })

  it('局域网 IP / 域名 不算', () => {
    expect(isLocalOnlyUrl('https://203.0.113.9:4173/?room=ABC234')).toBe(false)
    expect(isLocalOnlyUrl('https://easyretro.example.com/?room=ABC234')).toBe(false)
  })

  it('非法 URL 不抛异常（返回 false，不误报）', () => {
    expect(isLocalOnlyUrl('not a url')).toBe(false)
    expect(isLocalOnlyUrl('')).toBe(false)
  })
})
