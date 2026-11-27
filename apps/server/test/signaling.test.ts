import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import WebSocket from 'ws'
import {
  PROTOCOL_VERSION,
  type Message,
  type PeerSummary,
  type RoomMessage,
  type ServerMessage,
  decode,
  encode,
  generateRoomCode,
  isValidRoomCode,
} from '@erg/protocol'
import { allocateRoomCode, createSignalingServer, type SignalingServer } from '../src/signaling.ts'

function peer(id: string, romSha1 = 'sha-aaa', buildId = 'build-1'): PeerSummary {
  return { peerId: id, displayName: id, romSha1, coreId: 'quicknes', coreBuildId: buildId }
}

interface TestClient {
  socket: WebSocket
  messages: ServerMessage[]
  waitFor<T extends ServerMessage['t']>(
    type: T,
    timeoutMs?: number,
  ): Promise<Extract<ServerMessage, { t: T }>>
  send(message: Message): void
  close(): void
}

async function connect(port: number): Promise<TestClient> {
  const socket = new WebSocket(`ws://127.0.0.1:${port}`)
  const messages: ServerMessage[] = []
  const waiters: Array<{ type: string; resolve: (value: ServerMessage) => void }> = []

  socket.on('message', (raw) => {
    const message = decode(String(raw))
    messages.push(message as ServerMessage)
    for (let index = waiters.length - 1; index >= 0; index -= 1) {
      if (waiters[index]!.type === message.t) {
        waiters[index]!.resolve(message as ServerMessage)
        waiters.splice(index, 1)
      }
    }
  })

  await new Promise<void>((resolve, reject) => {
    socket.once('open', () => resolve())
    socket.once('error', reject)
  })

  return {
    socket,
    messages,
    waitFor(type, timeoutMs = 2000) {
      const existing = messages.find((message) => message.t === type)
      if (existing) return Promise.resolve(existing as never)
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`等待 ${type} 超时`)), timeoutMs)
        waiters.push({
          type,
          resolve: (value) => {
            clearTimeout(timer)
            resolve(value as never)
          },
        })
      })
    },
    send(message) {
      socket.send(encode(message))
    },
    close() {
      socket.close()
    },
  }
}

describe('signaling server', () => {
  let server: SignalingServer

  beforeEach(async () => {
    server = await createSignalingServer({ port: 0, host: '127.0.0.1' })
  })

  afterEach(async () => {
    await server.close()
  })

  it('创建房间并分配槽位，双方都 ready 后下发 start', async () => {
    const host = await connect(server.port)
    const guest = await connect(server.port)
    const code = generateRoomCode()

    host.send({ t: 'hello', v: PROTOCOL_VERSION, room: code, peer: peer('host'), create: true })
    const hostRoom = (await host.waitFor('room')) as RoomMessage
    expect(hostRoom.you).toBe('host')
    expect(hostRoom.slots.host).toBe(0)

    guest.send({ t: 'hello', v: PROTOCOL_VERSION, room: code, peer: peer('guest') })
    const guestRoom = (await guest.waitFor('room')) as RoomMessage
    expect(guestRoom.slots.guest).toBe(1)
    expect(guestRoom.peers).toHaveLength(2)

    host.send({ t: 'ready', v: PROTOCOL_VERSION, ready: true })
    guest.send({ t: 'ready', v: PROTOCOL_VERSION, ready: true })
    const start = await host.waitFor('start')
    expect(start.inputDelay).toBeGreaterThanOrEqual(2)
    expect(start.players).toBe(2)

    host.close()
    guest.close()
  })

  it('房间不存在且未要求创建时被拒绝', async () => {
    const guest = await connect(server.port)
    guest.send({ t: 'hello', v: PROTOCOL_VERSION, room: generateRoomCode(), peer: peer('guest') })
    const reject = await guest.waitFor('reject')
    expect(reject.code).toBe('room')
    guest.close()
  })

  it('房间满员后拒绝第三位玩家', async () => {
    const code = generateRoomCode()
    const a = await connect(server.port)
    const b = await connect(server.port)
    const c = await connect(server.port)
    a.send({ t: 'hello', v: PROTOCOL_VERSION, room: code, peer: peer('a'), create: true })
    await a.waitFor('room')
    b.send({ t: 'hello', v: PROTOCOL_VERSION, room: code, peer: peer('b') })
    await b.waitFor('room')
    c.send({ t: 'hello', v: PROTOCOL_VERSION, room: code, peer: peer('c') })
    const reject = await c.waitFor('reject')
    expect(reject.code).toBe('full')
    a.close()
    b.close()
    c.close()
  })

  it('信令消息按 to/from 精确转发，不广播给第三方', async () => {
    const code = generateRoomCode()
    const a = await connect(server.port)
    const b = await connect(server.port)
    a.send({ t: 'hello', v: PROTOCOL_VERSION, room: code, peer: peer('a'), create: true })
    await a.waitFor('room')
    b.send({ t: 'hello', v: PROTOCOL_VERSION, room: code, peer: peer('b') })
    await b.waitFor('room')

    a.send({
      t: 'signal',
      v: PROTOCOL_VERSION,
      to: 'b',
      data: { kind: 'offer', sdp: 'v=0-fake' },
    })
    const received = await b.waitFor('signal')
    expect(received.from).toBe('a')
    expect(received.data).toEqual({ kind: 'offer', sdp: 'v=0-fake' })
    a.close()
    b.close()
  })

  it('二进制帧被拒绝（防止把 ROM 塞进信令通道）', async () => {
    const client = await connect(server.port)
    client.socket.send(Buffer.from([0x4e, 0x45, 0x53, 0x1a]))
    const reject = await client.waitFor('reject')
    expect(reject.detail).toContain('二进制')
    client.close()
  })

  it('超大消息导致连接被关闭（不允许把信令通道当文件传输）', async () => {
    const client = await connect(server.port)
    const closed = new Promise<void>((resolve) => client.socket.once('close', () => resolve()))
    client.socket.send(JSON.stringify({ t: 'hello', v: PROTOCOL_VERSION, pad: 'x'.repeat(200_000) }))
    await closed
    expect(client.socket.readyState).not.toBe(WebSocket.OPEN)
  })

  it('协议版本不匹配被拒绝', async () => {
    const client = await connect(server.port)
    client.socket.send(JSON.stringify({ t: 'ready', v: 999, ready: true }))
    const reject = await client.waitFor('reject')
    expect(reject.code).toBe('version')
    client.close()
  })

  it('一方断开后另一方收到 bye', async () => {
    const code = generateRoomCode()
    const a = await connect(server.port)
    const b = await connect(server.port)
    a.send({ t: 'hello', v: PROTOCOL_VERSION, room: code, peer: peer('a'), create: true })
    await a.waitFor('room')
    b.send({ t: 'hello', v: PROTOCOL_VERSION, room: code, peer: peer('b') })
    await b.waitFor('room')
    b.close()
    const bye = await a.waitFor('bye')
    expect(bye.peerId).toBe('b')
    a.close()
  })

  it('房间码生成：6 位、无易混字符', () => {
    for (let index = 0; index < 200; index += 1) {
      const code = generateRoomCode()
      expect(code).toHaveLength(6)
      expect(isValidRoomCode(code)).toBe(true)
      expect(code).not.toMatch(/[01OI]/)
    }
  })

  it('allocateRoomCode 避开已存在的房间', () => {
    const rooms = new Map<string, never>()
    rooms.set('AAAAAA', undefined as never)
    // 让随机函数先返回 0（= 'A'），再返回非 0
    let call = 0
    const random = () => (call++ === 0 ? 0 : 0.5)
    const code = allocateRoomCode(rooms as never, random)
    expect(code).not.toBe('AAAAAA')
  })
})
