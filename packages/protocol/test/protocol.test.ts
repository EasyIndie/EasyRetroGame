import { describe, expect, it } from 'vitest'
import { PROTOCOL_VERSION } from '../src/index.ts'

describe('protocol', () => {
  it('版本号是正整数且已冻结', () => {
    expect(Number.isInteger(PROTOCOL_VERSION)).toBe(true)
    // v3：新增 snapshot 消息（desync 重同步 / 断线追帧，ADR 0008 阶段 B）。改这个数字必须同步改 ADR 与两端。
    expect(PROTOCOL_VERSION).toBe(3)
  })
})

import { describe as describeMessages, expect as expectMessages, it as itMessages } from 'vitest'
import {
  decode,
  encode,
  generateRoomCode,
  isValidRoomCode,
  ProtocolError,
  PROTOCOL_VERSION as V,
} from '../src/index.ts'
import type { Message } from '../src/index.ts'

/**
 * 协议是跨端契约（浏览器 ⇄ 服务端，将来还有 v0.2 的观战），
 * 之前只有"版本号等于 1"一条断言，等于没有覆盖。
 * 这里覆盖：往返编解码、必须拒收的畸形消息、房间码字符集。
 */
describeMessages('协议往返（encode → decode 必须等价）', () => {
  const peer = {
    peerId: 'peer-1',
    displayName: '玩家-1234',
    romSha1: 'a'.repeat(40),
    coreId: 'quicknes',
    coreBuildId: 'build-1',
  }

  const samples: Message[] = [
    { t: 'hello', v: V, room: 'ABC234', peer, create: true },
    { t: 'ready', v: V, ready: true },
    { t: 'ping', v: V, id: 7, at: 1234567890 },
    { t: 'pong', v: V, id: 7, at: 1234567890 },
    { t: 'signal', v: V, to: 'peer-2', data: { kind: 'offer', sdp: 'v=0' } },
    {
      t: 'signal',
      v: V,
      to: 'peer-2',
      data: { kind: 'ice', candidate: 'cand', sdpMid: null, sdpMLineIndex: 0 },
    },
    { t: 'relay', v: V, to: 'peer-2', payload: 'input-bits' },
    { t: 'bye', v: V, peerId: 'peer-2', reason: 'left' },
  ]

  for (const message of samples) {
    itMessages(`${message.t} 往返不变`, () => {
      expectMessages(decode(encode(message))).toEqual(message)
    })
  }
})

describeMessages('拒收畸形消息', () => {
  const reject = (raw: string) => expectMessages(() => decode(raw)).toThrow()

  itMessages('非 JSON', () => reject('not json'))
  itMessages('缺少版本号', () => reject('{"t":"ping","id":1,"at":0}'))
  itMessages('版本号不匹配（服务端与旧客户端不会互相误解）', () =>
    reject(JSON.stringify({ t: 'ping', v: 99, id: 1, at: 0 })),
  )
  itMessages('未知消息类型', () => reject(JSON.stringify({ t: 'teleport', v: V })))
  itMessages('字段类型不对', () => reject(JSON.stringify({ t: 'ready', v: V, ready: 'yes' })))
  itMessages('signal 缺 data.kind', () =>
    reject(JSON.stringify({ t: 'signal', v: V, to: 'p2', data: { sdp: 'x' } })),
  )
  itMessages('bye 缺 peerId', () => reject(JSON.stringify({ t: 'bye', v: V, reason: 'left' })))
  itMessages('peer 缺字段', () =>
    reject(JSON.stringify({ t: 'hello', v: V, room: 'ABC234', peer: { peerId: 'p' }, create: true })),
  )
  itMessages('空字符串', () => reject(''))
  itMessages('顶层不是对象', () => reject('[]'))
})

describeMessages('房间码', () => {
  itMessages('6 位，且不含易混字符（0/O/1/I）', () => {
    for (let index = 0; index < 200; index += 1) {
      const code = generateRoomCode()
      expectMessages(code).toMatch(/^[A-Z0-9]{6}$/)
      expectMessages(code).not.toMatch(/[01OI]/)
      expectMessages(isValidRoomCode(code)).toBe(true)
    }
  })

  itMessages('非法房间码被拒（大小写/长度/字符集）', () => {
    for (const bad of ['abc234', 'ABC23', 'ABC2345', 'ABC23!', '', '  ABC234']) {
      expectMessages(isValidRoomCode(bad), bad).toBe(false)
    }
  })

  it('pick：房主换游戏的消息可编码/解码，target 缺字段时报错', () => {
    const message = {
      t: 'pick' as const,
      v: PROTOCOL_VERSION,
      target: { romSha1: 'a'.repeat(40), romName: 'game.nes' },
    }
    expect(decode(encode(message))).toEqual(message)

    expect(() => decode(JSON.stringify({ t: 'pick', v: PROTOCOL_VERSION }))).toThrow(ProtocolError)
    expect(() =>
      decode(JSON.stringify({ t: 'pick', v: PROTOCOL_VERSION, target: { romName: 'x' } })),
    ).toThrow(ProtocolError)
  })

  it('room：带 target 的房间快照可以解码（旧字段依然可选）', () => {
    const room = {
      t: 'room' as const,
      v: PROTOCOL_VERSION,
      room: 'ABC234',
      you: 'p1',
      host: 'p1',
      peers: [],
      state: 'waiting' as const,
      slots: {},
      ready: {},
      target: { romSha1: 'a'.repeat(40) },
    }
    expect(decode(encode(room))).toEqual(room)
  })
})
