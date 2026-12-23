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

/** 等一条"新的" room 消息（waitFor 会返回已缓存的第一条，看准备状态时必须用这个） */
async function waitForNewRoom(client: TestClient, from: number): Promise<RoomMessage> {
  for (let index = 0; index < 200; index += 1) {
    const found = client.messages
      .slice(from)
      .filter((message) => message.t === 'room')
      .at(-1)
    if (found) return found as RoomMessage
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error('等待新的 room 消息超时')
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

describe('signaling server · 资源上限（防止被一个脚本打垮）', () => {
  it('房间数超过上限后拒绝新房间（已有的不受影响）', async () => {
    const limited = await createSignalingServer({ port: 0, host: '127.0.0.1', maxRooms: 1 })
    try {
      const first = await connect(limited.port)
      first.send({
        t: 'hello',
        v: PROTOCOL_VERSION,
        room: generateRoomCode(),
        peer: peer('host'),
        create: true,
      })
      await first.waitFor('room')

      const second = await connect(limited.port)
      second.send({
        t: 'hello',
        v: PROTOCOL_VERSION,
        room: generateRoomCode(),
        peer: peer('host2'),
        create: true,
      })
      const rejected = await second.waitFor('reject')
      expect(rejected.code).toBe('full')
      expect(rejected.detail).toContain('房间已满')
      // 已有房间仍然可用
      expect(limited.rooms.size).toBe(1)
      first.close()
      second.close()
    } finally {
      await limited.close()
    }
  })

  it('单连接消息过多会被断开（限速窗口内超量）', async () => {
    const limited = await createSignalingServer({
      port: 0,
      host: '127.0.0.1',
      maxMessagesPerWindow: 5,
      rateWindowMs: 5000,
    })
    try {
      const client = await connect(limited.port)
      client.send({
        t: 'hello',
        v: PROTOCOL_VERSION,
        room: generateRoomCode(),
        peer: peer('host'),
        create: true,
      })
      await client.waitFor('room')
      // 连发 ping：超过 5 条后服务端应主动关闭
      for (let index = 0; index < 20; index += 1) {
        client.send({ t: 'ping', v: PROTOCOL_VERSION, id: index, at: Date.now() })
      }
      await new Promise((resolve) => setTimeout(resolve, 300))
      expect(client.socket.readyState).toBe(client.socket.CLOSED)
      client.close()
    } finally {
      await limited.close()
    }
  })
})

describe('signaling server · 房间回收', () => {
  it('按最后活动时间回收：长局不会被 createdAt 误杀，空闲房间会被清掉', async () => {
    const limited = await createSignalingServer({ port: 0, host: '127.0.0.1', roomTtlMs: 1_000 })
    try {
      const client = await connect(limited.port)
      const code = generateRoomCode()
      client.send({ t: 'hello', v: PROTOCOL_VERSION, room: code, peer: peer('host'), create: true })
      await client.waitFor('room')
      const room = limited.rooms.get(code)
      expect(room).toBeTruthy()

      // 有 peer、且刚活动过：不能因为“创建超过 TTL”被删
      room!.createdAt = Date.now() - 60_000
      room!.lastActivityAt = Date.now()
      limited.sweep()
      expect(limited.rooms.has(code)).toBe(true)

      // 真正空闲超过 TTL：删掉
      room!.lastActivityAt = Date.now() - 5_000
      limited.sweep()
      expect(limited.rooms.has(code)).toBe(false)
      client.close()
    } finally {
      await limited.close()
    }
  })
})

describe('signaling server', () => {
  let server: SignalingServer

  beforeEach(async () => {
    server = await createSignalingServer({ port: 0, host: '127.0.0.1' })
  })

  afterEach(async () => {
    await server.close()
  })

  it('准备状态互相可见：一方准备后另一方能看到，且不会误报开局', async () => {
    const host = await connect(server.port)
    const guest = await connect(server.port)
    const code = generateRoomCode()

    host.send({ t: 'hello', v: PROTOCOL_VERSION, room: code, peer: peer('host'), create: true })
    await host.waitFor('room')
    guest.send({ t: 'hello', v: PROTOCOL_VERSION, room: code, peer: peer('guest'), create: false })
    await guest.waitFor('room')

    // 被邀请方先准备：房主必须能看到 guest 已准备
    const marker = host.messages.length
    guest.send({ t: 'ready', v: PROTOCOL_VERSION, ready: true })
    const hostView = await waitForNewRoom(host, marker)
    expect(hostView.ready.guest).toBe(true)
    expect(hostView.ready.host).toBe(false)
    // 只有一人准备时不能进入 ready/playing（否则大厅无法表达"还差谁"）
    expect(hostView.state).toBe('waiting')

    // 房主准备后：全体 ready，state 才变成 ready，并下发 start
    const guestMarker = guest.messages.length
    host.send({ t: 'ready', v: PROTOCOL_VERSION, ready: true })
    const readyView = await waitForNewRoom(guest, guestMarker)
    expect(readyView.ready).toEqual({ host: true, guest: true })
    expect(readyView.state).toBe('ready')
    const start = await guest.waitFor('start')
    expect(start.players).toBe(2)

    host.close()
    guest.close()
  })

  it('中继数据不计入信令条数限速（否则开局一秒后就被断开）', async () => {
    const host = await connect(server.port)
    const guest = await connect(server.port)
    const code = generateRoomCode()
    host.send({ t: 'hello', v: PROTOCOL_VERSION, room: code, peer: peer('host'), create: true })
    await host.waitFor('room')
    guest.send({ t: 'hello', v: PROTOCOL_VERSION, room: code, peer: peer('guest'), create: false })
    await guest.waitFor('room')

    // 一帧一条：60fps × 2s 就是 120 条，正好顶到信令限速门槛上。
    for (let index = 0; index < 200; index += 1) {
      guest.send({ t: 'relay', v: PROTOCOL_VERSION, to: 'host', payload: 'eA' })
    }
    // 中继帧之后连接必须还活着：还能正常准备
    guest.send({ t: 'ready', v: PROTOCOL_VERSION, ready: true })
    const marker = host.messages.length
    const view = await waitForNewRoom(host, marker)
    expect(view.ready.guest).toBe(true)
    await expect.poll(() => guest.socket.readyState).toBe(WebSocket.OPEN)

    host.close()
    guest.close()
  })

  it('聚合指标：房间、玩家、开局、中继转发与拒绝都可计数', async () => {
    const host = await connect(server.port)
    const guest = await connect(server.port)
    const code = generateRoomCode()
    host.send({ t: 'hello', v: PROTOCOL_VERSION, room: code, peer: peer('host'), create: true })
    await host.waitFor('room')
    guest.send({ t: 'hello', v: PROTOCOL_VERSION, room: code, peer: peer('guest'), create: false })
    await guest.waitFor('room')

    expect(server.stats().roomsCreated).toBe(1)
    expect(server.stats().roomsActive).toBe(1)
    expect(server.stats().peersActive).toBe(2)

    host.send({ t: 'ready', v: PROTOCOL_VERSION, ready: true })
    guest.send({ t: 'ready', v: PROTOCOL_VERSION, ready: true })
    await guest.waitFor('start')
    expect(server.stats().roomsStarted).toBe(1)

    guest.send({ t: 'relay', v: PROTOCOL_VERSION, to: 'host', payload: 'eA' })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(server.stats().relayFrames).toBe(1)
    expect(server.stats().relayBytes).toBe(2)

    // 房间不存在会被拒绝，拒绝计数必须能反映异常（不暴露任何房间内容）
    const stranger = await connect(server.port)
    stranger.send({
      t: 'hello',
      v: PROTOCOL_VERSION,
      room: 'ZZZZZZ',
      peer: peer('stranger'),
      create: false,
    })
    await stranger.waitFor('reject')
    expect(server.stats().rejects).toBeGreaterThan(0)

    host.close()
    guest.close()
    stranger.close()
  })

  it('同一个 peerId 重连：顶掉旧连接，而不是判"房间已满"', async () => {
    const host = await connect(server.port)
    const code = generateRoomCode()
    host.send({ t: 'hello', v: PROTOCOL_VERSION, room: code, peer: peer('host'), create: true })
    await host.waitFor('room')

    // 第一次进来（比如 StrictMode 双挂载的第一条连接），不关闭就再连一次 —— 房间已满的场景
    const first = await connect(server.port)
    first.send({ t: 'hello', v: PROTOCOL_VERSION, room: code, peer: peer('guest'), create: false })
    await first.waitFor('room')

    // 同一个 peerId 再连：必须被接受（重连），而不是 '房间已满（full）'
    const second = await connect(server.port)
    second.send({ t: 'hello', v: PROTOCOL_VERSION, room: code, peer: peer('guest'), create: false })
    const view = await second.waitFor('room')
    if (view.t !== 'room') throw new Error('重连后被拒绝了')
    expect(view.peers.map((item) => item.peerId).sort()).toEqual(['guest', 'host'])
    // 旧连接被服务端关掉，避免两条连接同时算一个人
    await expect.poll(() => first.socket.readyState).toBe(WebSocket.CLOSED)

    host.close()
    first.close()
    second.close()
  })

  it('同一条连接重复 hello：幂等，不会把自己算成"再来一个人"', async () => {
    const host = await connect(server.port)
    const guest = await connect(server.port)
    const code = generateRoomCode()

    host.send({ t: 'hello', v: PROTOCOL_VERSION, room: code, peer: peer('host'), create: true })
    await host.waitFor('room')
    guest.send({ t: 'hello', v: PROTOCOL_VERSION, room: code, peer: peer('guest'), create: false })
    await guest.waitFor('room')

    // 客户端换 ROM 后会带着新指纹重新声明身份；客户端换 ROM 只是换 romSha1，
    // 房间已经坐满两人，但 repeat hello 不该被拒。
    guest.send({
      t: 'hello',
      v: PROTOCOL_VERSION,
      room: code,
      peer: peer('guest', 'sha-bbb'),
      create: false,
    })
    const marker = host.messages.length
    const view = await waitForNewRoom(host, marker)
    expect(view.peers.map((item) => item.peerId).sort()).toEqual(['guest', 'host'])
    expect(guest.messages.some((message) => message.t === 'reject')).toBe(false)

    host.close()
    guest.close()
  })

  it('大厅里换游戏：房主换 → 目标更新、所有人重新准备（不用退出重建房间）', async () => {
    const host = await connect(server.port)
    const guest = await connect(server.port)
    const code = generateRoomCode()

    host.send({
      t: 'hello',
      v: PROTOCOL_VERSION,
      room: code,
      peer: peer('host', 'rom-a'),
      create: true,
      target: { romSha1: 'rom-a', romName: 'A.nes' },
    })
    await host.waitFor('room')
    guest.send({ t: 'hello', v: PROTOCOL_VERSION, room: code, peer: peer('guest', 'rom-a') })
    const guestView = await guest.waitFor('room')
    // 受邀方一进来就知道要玩什么（不再靠 URL 猜）
    expect(guestView.target).toEqual({ romSha1: 'rom-a', romName: 'A.nes' })

    // 房主已经准备了（换游戏要能把他打回"未准备"）
    const marker = guest.messages.length
    host.send({ t: 'ready', v: PROTOCOL_VERSION, ready: true })
    const afterReady = await waitForNewRoom(guest, marker)
    expect(afterReady.ready.host).toBe(true)

    // 房主换游戏：目标变成 B，且两人都被置为未准备（换了游戏当然要重新确认）
    const retargetMarker = guest.messages.length
    host.send({
      t: 'pick',
      v: PROTOCOL_VERSION,
      target: { romSha1: 'rom-b', romName: 'B.nes' },
    })
    const retargeted = await waitForNewRoom(guest, retargetMarker)
    expect(retargeted.target).toEqual({ romSha1: 'rom-b', romName: 'B.nes' })
    expect(retargeted.ready).toEqual({ host: false, guest: false })
    expect(retargeted.state).toBe('waiting')
    // 房主自己的身份也跟着更新（否则一会儿握手比对会判成"ROM 不一致"）
    expect(retargeted.peers.find((item) => item.peerId === 'host')?.romSha1).toBe('rom-b')

    host.close()
    guest.close()
  })

  it('对局开始后拒绝换游戏（中途换 ROM 必然 desync）', async () => {
    const host = await connect(server.port)
    const guest = await connect(server.port)
    const code = generateRoomCode()

    host.send({ t: 'hello', v: PROTOCOL_VERSION, room: code, peer: peer('host'), create: true })
    await host.waitFor('room')
    guest.send({ t: 'hello', v: PROTOCOL_VERSION, room: code, peer: peer('guest'), create: false })
    await guest.waitFor('room')
    host.send({ t: 'ready', v: PROTOCOL_VERSION, ready: true })
    guest.send({ t: 'ready', v: PROTOCOL_VERSION, ready: true })
    await guest.waitFor('start')

    const marker = guest.messages.length
    host.send({ t: 'pick', v: PROTOCOL_VERSION, target: { romSha1: 'other' } })
    const rejection = await host.waitFor('reject')
    expect(rejection.detail).toContain('无法换游戏')
    // 不要广播"已经换了"：目标必须还是原来那份
    expect(guest.messages.slice(marker).filter((item) => item.t === 'room')).toHaveLength(0)

    host.close()
    guest.close()
  })

  it('受邀方发 pick 只更新自己的身份，不改房间目标', async () => {
    const host = await connect(server.port)
    const guest = await connect(server.port)
    const code = generateRoomCode()

    host.send({
      t: 'hello',
      v: PROTOCOL_VERSION,
      room: code,
      peer: peer('host', 'rom-a'),
      create: true,
      target: { romSha1: 'rom-a' },
    })
    await host.waitFor('room')
    guest.send({ t: 'hello', v: PROTOCOL_VERSION, room: code, peer: peer('guest', 'rom-x'), create: false })
    await guest.waitFor('room')

    const marker = host.messages.length
    guest.send({ t: 'pick', v: PROTOCOL_VERSION, target: { romSha1: 'rom-a' } })
    const view = await waitForNewRoom(host, marker)
    expect(view.target).toEqual({ romSha1: 'rom-a' })
    expect(view.peers.find((item) => item.peerId === 'guest')?.romSha1).toBe('rom-a')
    // 目标没变 → 准备状态也不该被清掉
    expect(view.state).toBe('waiting')

    host.close()
    guest.close()
  })

  it('取消准备：ready 状态可以被撤回', async () => {
    const host = await connect(server.port)
    const guest = await connect(server.port)
    const code = generateRoomCode()

    host.send({ t: 'hello', v: PROTOCOL_VERSION, room: code, peer: peer('host'), create: true })
    await host.waitFor('room')
    guest.send({ t: 'hello', v: PROTOCOL_VERSION, room: code, peer: peer('guest'), create: false })
    await guest.waitFor('room')

    guest.send({ t: 'ready', v: PROTOCOL_VERSION, ready: true })
    await new Promise((resolve) => setTimeout(resolve, 60))
    const marker = host.messages.length
    guest.send({ t: 'ready', v: PROTOCOL_VERSION, ready: false })
    const view = await waitForNewRoom(host, marker)
    expect(view.ready.guest).toBe(false)

    host.close()
    guest.close()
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

  it('开局后掉线重连：原 peerId 回到原槽位并收到 start；缺席时新玩家可补位', async () => {
    const host = await connect(server.port)
    const guest = await connect(server.port)
    const code = generateRoomCode()

    host.send({ t: 'hello', v: PROTOCOL_VERSION, room: code, peer: peer('host'), create: true })
    await host.waitFor('room')
    guest.send({ t: 'hello', v: PROTOCOL_VERSION, room: code, peer: peer('guest'), create: false })
    await guest.waitFor('room')
    host.send({ t: 'ready', v: PROTOCOL_VERSION, ready: true })
    guest.send({ t: 'ready', v: PROTOCOL_VERSION, ready: true })
    await guest.waitFor('start')

    // 受邀方断线（连接关闭）→ 房主收到 bye；房间仍在且保留 started
    guest.close()
    const bye = await host.waitFor('bye')
    expect(bye.peerId).toBe('guest')
    await new Promise((resolve) => setTimeout(resolve, 30))

    // 同一 peerId 重连：允许进入已开局房间，回到原槽位 1，且补发 start
    const guestAgain = await connect(server.port)
    const hostMarker = host.messages.length
    guestAgain.send({ t: 'hello', v: PROTOCOL_VERSION, room: code, peer: peer('guest'), create: false })
    const rejoinedRoom = await guestAgain.waitFor('room')
    if (rejoinedRoom.t !== 'room') throw new Error('重连被拒绝')
    expect(rejoinedRoom.slots.guest).toBe(1)
    expect(rejoinedRoom.state).toBe('playing')
    const startAgain = await guestAgain.waitFor('start')
    expect(startAgain.players).toBe(2)
    // 房主看到对端回来（peers 重新变成 2，掉线标记可清除）
    const back = await waitForNewRoom(host, hostMarker)
    expect(back.peers.map((item) => item.peerId).sort()).toEqual(['guest', 'host'])

    // 再断线换一个全新 peerId（新标签页）：缺席一个玩家时可补位到空槽
    guestAgain.close()
    await host.waitFor('bye')
    await new Promise((resolve) => setTimeout(resolve, 30))
    const replacement = await connect(server.port)
    replacement.send({ t: 'hello', v: PROTOCOL_VERSION, room: code, peer: peer('newbie'), create: false })
    const replacedRoom = await replacement.waitFor('room')
    if (replacedRoom.t !== 'room') throw new Error('补位被拒绝')
    expect(replacedRoom.slots.newbie).toBe(1)
    await replacement.waitFor('start')

    host.close()
    replacement.close()
  })

  it('观战者：不占玩家位、不影响开局判定，且可以中途进来看', async () => {
    const host = await connect(server.port)
    const guest = await connect(server.port)
    const watcher = await connect(server.port)
    const code = generateRoomCode()

    host.send({ t: 'hello', v: PROTOCOL_VERSION, room: code, peer: peer('host'), create: true })
    await host.waitFor('room')
    guest.send({ t: 'hello', v: PROTOCOL_VERSION, room: code, peer: peer('guest'), create: false })
    await guest.waitFor('room')
    watcher.send({
      t: 'hello',
      v: PROTOCOL_VERSION,
      room: code,
      peer: peer('watcher'),
      create: false,
      role: 'spectator',
    })
    const watcherView = await watcher.waitFor('room')
    expect(watcherView.roles?.watcher).toBe('spectator')
    // 观战者没有玩家槽位（否则 UI 会以为他抢了 P1）
    expect(watcherView.slots.watcher).toBeUndefined()

    // 两个玩家准备后照样能开局：观众没准备好这回事
    host.send({ t: 'ready', v: PROTOCOL_VERSION, ready: true })
    const guestMarker = guest.messages.length
    guest.send({ t: 'ready', v: PROTOCOL_VERSION, ready: true })
    const start = await guest.waitFor('start')
    expect(start.players).toBe(2)
    expect(guest.messages.length).toBeGreaterThan(guestMarker)

    // 开局之后**谁都不能再进**：观众是锁步副本，中途进场需要快照同步（v0.2）
    const late = await connect(server.port)
    late.send({
      t: 'hello',
      v: PROTOCOL_VERSION,
      room: code,
      peer: peer('late'),
      create: false,
      role: 'spectator',
    })
    const lateReject = await late.waitFor('reject')
    expect(lateReject.detail).toContain('中途观战')
    // 以玩家身份进已开局的房间同样被拒绝
    const johnny = await connect(server.port)
    johnny.send({ t: 'hello', v: PROTOCOL_VERSION, room: code, peer: peer('johnny'), create: false })
    expect((await johnny.waitFor('reject')).detail).toContain('已经开始')

    host.close()
    guest.close()
    watcher.close()
    late.close()
    johnny.close()
  })

  it('观众席有上限（不能无限人围观把单进程拖垮）', async () => {
    const small = await createSignalingServer({ port: 0, host: '127.0.0.1', maxSpectators: 1 })
    try {
      const host = await connect(small.port)
      const code = generateRoomCode()
      host.send({ t: 'hello', v: PROTOCOL_VERSION, room: code, peer: peer('host'), create: true })
      await host.waitFor('room')
      const first = await connect(small.port)
      first.send({
        t: 'hello',
        v: PROTOCOL_VERSION,
        room: code,
        peer: peer('w1'),
        create: false,
        role: 'spectator',
      })
      await first.waitFor('room')
      const second = await connect(small.port)
      second.send({
        t: 'hello',
        v: PROTOCOL_VERSION,
        room: code,
        peer: peer('w2'),
        create: false,
        role: 'spectator',
      })
      expect((await second.waitFor('reject')).detail).toContain('观众席已满')
      host.close()
      first.close()
      second.close()
    } finally {
      await small.close()
    }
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
