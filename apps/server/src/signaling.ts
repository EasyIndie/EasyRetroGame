/**
 * 房间与信令服务。
 *
 * 职责边界（ADR 0003 硬约束）：
 *   - 只做：房间生命周期、玩家槽位、就绪状态、WebRTC 信令转发、ICE 凭证。
 *   - **绝不做**：接收 ROM、转发画面、存储输入流、做游戏进程。
 *   - 任何二进制帧一律拒绝（防止有人把 ROM 当"信令"塞进来）。
 *
 * MVP 形态：单进程 + 内存房间（无 Redis、无数据库），进程重启即清空。
 */
import { randomUUID } from 'node:crypto'
import type { Server as HttpServer } from 'node:http'
import { WebSocketServer, type WebSocket } from 'ws'
import {
  type HelloMessage,
  type PeerSummary,
  type PeerRole,
  type PickMessage,
  type RoomTarget,
  PROTOCOL_VERSION,
  type RoomMessage,
  type ServerMessage,
  type Slot,
  decode,
  encode,
  generateRoomCode,
  isValidRoomCode,
  type RejectMessage,
} from '@erg/protocol'

/**
 * 服务端职责/禁区的唯一真源（测试与文档都引用它，避免"说了不做"）。
 */
export const SERVER_BOOTSTRAP = {
  responsibilities: ['room-lifecycle', 'signaling', 'ice-credentials', 'stun-address-discovery'] as const,
  forbidden: ['rom-content', 'frame-buffer', 'input-stream'] as const,
}

export interface RoomPeer {
  peerId: string
  summary: PeerSummary
  socket: WebSocket
  ready: boolean
  slot: Slot
  /** 观战者不占玩家槽位、不影响开局判定 */
  role: PeerRole
}

export interface Room {
  code: string
  host: PeerId
  peers: Map<string, RoomPeer>
  state: RoomMessage['state']
  createdAt: number
  /** 最后一次活动（任何信令/中继/准备/心跳都算）：TTL 必须按它算，否则长局会被误杀 */
  lastActivityAt: number
  /** 对局是否已开始（开始后不再接受新玩家；原玩家断线可回到原槽位） */
  started: boolean
  /** 当前要玩的游戏（房主可以随时换，换完所有人重新准备） */
  target: RoomTarget
  /**
   * 曾加入过本房间的成员身份（角色 + 槽位）。
   *
   * 开局后 `peers` 里只剩在线的人；断线重连要回到**原槽位**而不是被当成新人
   * （否则房主/受邀方角色会互换，快照追帧方向和 ROM 责任都会乱）。
   */
  members: Map<string, { role: PeerRole; slot: Slot }>
}

type PeerId = string

export interface ServerOptions {
  /** 房间空闲多久后被回收（毫秒） */
  roomTtlMs?: number
  /** 单房间里最多几人（MVP 2 人） */
  maxPeers?: number
  /** 单房间最多几个观众（观战者不占玩家位） */
  maxSpectators?: number
  /** 单条消息最大字节数（防止有人用信令通道传大文件） */
  maxMessageBytes?: number
  /** 同时存在的房间上限（防止有人脚本无限建房把内存吃光） */
  maxRooms?: number
  /** 单个连接每窗口允许的信令消息数（不含中继数据，挡住批量刷包） */
  maxMessagesPerWindow?: number
  /** 单个连接每窗口允许的中继字节数（中继数据量随帧率走，必须单独算） */
  maxRelayBytesPerWindow?: number
  /** 限速窗口（毫秒） */
  rateWindowMs?: number
  /** 允许的来源（浏览器直连时需要） */
  onLog?: (event: string, detail?: Record<string, unknown>) => void
}

/**
 * 服务可用性指标：只暴露聚合计数，不含房间码、peerId、ROM 指纹或任何内容。
 *
 * `/metrics` 用它回答"服务是否在正常工作"：
 * 有没有人在建房、有没有真的开局、中继有没有在转发、拒绝是不是异常升高。
 */
export interface SignalingStats {
  uptimeSeconds: number
  roomsActive: number
  peersActive: number
  sockets: number
  roomsCreated: number
  roomsStarted: number
  relayFrames: number
  relayBytes: number
  rejects: number
}

export interface SignalingServer {
  readonly port: number
  readonly rooms: Map<string, Room>
  /** 手动执行一次房间回收（测试用；生产由内部定时器调用） */
  sweep(): void
  /** 聚合运行指标（`/metrics` 与外部探针使用） */
  stats(): SignalingStats
  close(): Promise<void>
}

const DEFAULT_TTL_MS = 1000 * 60 * 60
/** 房间上限：单进程 MVP 够用即可，超出直接拒绝（宁可"稍后再试"也不要被内存打死） */
const DEFAULT_MAX_ROOMS = 200
/** 限速：正常操作是每秒 <10 条（ping 每 2s 一次）；给到 60 条/秒已经很宽松 */
const DEFAULT_MAX_MESSAGES_PER_WINDOW = 120
const DEFAULT_RATE_WINDOW_MS = 2000
/**
 * 中继数据单独限速（按字节）。
 *
 * 为什么必须分开：中继模式下一帧一条消息（60 条/秒）是**正常工作状态**，
 * 和信令消息混用一个"每秒 60 条"的窗口，会在开局一秒后就被判成刷包并断开
 * —— 表现是"两边都卡在同一帧，然后提示对方断线"。中继载荷本身很小（每帧几十字节），
 * 用字节窗口既能容纳正常流量，又挡得住真的往信令通道灌数据。
 */
const DEFAULT_MAX_RELAY_BYTES_PER_WINDOW = 512 * 1024

/**
 * 两种启动方式：
 *   1. 独立端口（测试/开发）：`createSignalingServer({ port })`
 *   2. 挂在已有的 HTTP(S) 服务器上（正式部署，单进程单端口）：
 *      `createSignalingServer({ port: 0, attachTo: server, path: '/signal' })`
 *
 * 第二种是正式形态：页面与信令同源。
 *   好处 1：不需要反向代理，也就不存在"代理忘了配 WebSocket"这种部署事故；
 *   好处 2：线上只有**一个**进程、一个端口要管。
 */
export function createSignalingServer(
  options: ServerOptions & {
    port: number
    host?: string
    /** 复用已有服务器（单端口部署）：此时 port 只用于上报 */
    attachTo?: HttpServer
    /** attachTo 模式下监听的路径（默认 /signal） */
    path?: string
  },
): Promise<SignalingServer> {
  const ttl = options.roomTtlMs ?? DEFAULT_TTL_MS
  const maxPeers = options.maxPeers ?? 2
  const maxSpectators = options.maxSpectators ?? 2
  const maxBytes = options.maxMessageBytes ?? 64 * 1024
  const maxRooms = options.maxRooms ?? DEFAULT_MAX_ROOMS
  const maxMessagesPerWindow = options.maxMessagesPerWindow ?? DEFAULT_MAX_MESSAGES_PER_WINDOW
  const maxRelayBytesPerWindow = options.maxRelayBytesPerWindow ?? DEFAULT_MAX_RELAY_BYTES_PER_WINDOW
  const rateWindowMs = options.rateWindowMs ?? DEFAULT_RATE_WINDOW_MS
  const log = options.onLog ?? (() => {})
  const attachPath = options.path ?? '/signal'

  const rooms = new Map<string, Room>()
  const startedAt = Date.now()
  let roomsCreated = 0
  let roomsStarted = 0
  let relayFrames = 0
  let relayBytes = 0
  let rejects = 0
  const wss = options.attachTo
    ? new WebSocketServer({ noServer: true, maxPayload: maxBytes })
    : new WebSocketServer({
        port: options.port,
        host: options.host ?? '0.0.0.0',
        maxPayload: maxBytes,
      })

  if (options.attachTo) {
    const server = options.attachTo
    server.on('upgrade', (request, socket, head) => {
      const url = new URL(request.url ?? '/', 'http://placeholder')
      if (url.pathname !== attachPath) {
        socket.destroy()
        return
      }
      wss.handleUpgrade(request, socket, head, (client) => wss.emit('connection', client, request))
    })
  }

  /** 每个连接当前所在的房间与身份 */
  const sessions = new WeakMap<WebSocket, { room: string; peerId: PeerId }>()

  const send = (socket: WebSocket, message: ServerMessage): void => {
    if (socket.readyState === socket.OPEN) socket.send(encode(message))
  }

  const reject = (socket: WebSocket, code: RejectMessage['code'], detail: string): void => {
    rejects += 1
    send(socket, { t: 'reject', v: PROTOCOL_VERSION, code, detail })
  }

  const roomSnapshot = (room: Room, you: PeerId): RoomMessage => {
    const slots: Record<PeerId, Slot> = {}
    const ready: Record<PeerId, boolean> = {}
    const roles: Record<PeerId, PeerRole> = {}
    for (const [peerId, peer] of room.peers) {
      roles[peerId] = peer.role
      // 观战者没有槽位：随便给 0 会让 UI 以为"他是 P1"
      if (peer.role === 'player') {
        slots[peerId] = peer.slot
        ready[peerId] = peer.ready
      }
    }
    return {
      t: 'room',
      v: PROTOCOL_VERSION,
      room: room.code,
      you,
      host: room.host,
      peers: [...room.peers.values()].map((peer) => peer.summary),
      state: room.state,
      slots,
      ready,
      target: room.target,
      roles,
    }
  }

  const broadcastRoom = (room: Room): void => {
    for (const [peerId, peer] of room.peers) send(peer.socket, roomSnapshot(room, peerId))
  }

  const cleanup = (): void => {
    const now = Date.now()
    for (const [code, room] of rooms) {
      // 未开局的空房间立即回收；已开局的房间保留到 TTL，给断线重连留出回来恢复的窗口。
      const idle = room.peers.size === 0 && !room.started
      // 用 lastActivityAt 而不是 createdAt：一局超过 1 小时是正常的，
      // 用创建时间回收会在对局中途把房间从表里删掉（中继/信令静默失效）。
      if (idle || now - room.lastActivityAt > ttl) {
        rooms.delete(code)
        log('room.cleanup', { code })
      }
    }
  }
  const timer = setInterval(cleanup, 60_000)
  timer.unref?.()

  const handleHello = (socket: WebSocket, message: HelloMessage): void => {
    const code = message.room
    if (!isValidRoomCode(code)) {
      reject(socket, 'room', '房间码格式不正确')
      return
    }
    let room = rooms.get(code)
    if (!room) {
      if (!message.create) {
        reject(socket, 'room', '房间不存在或已过期')
        return
      }
      if (rooms.size >= maxRooms) {
        // 不清理的话，一个脚本就能把进程内存吃光（房间靠 TTL 回收，但可以瞬间创建无数个）
        reject(socket, 'full', '服务器房间已满，请稍后再试')
        return
      }
      room = {
        code,
        host: message.peer.peerId,
        peers: new Map(),
        state: 'waiting',
        createdAt: Date.now(),
        lastActivityAt: Date.now(),
        started: false,
        // 房主建房时就带着目标游戏：受邀方一进来就知道要玩什么（不再靠 URL 猜）
        target: message.target ?? { romSha1: message.peer.romSha1 },
        members: new Map(),
      }
      rooms.set(code, room)
      roomsCreated += 1
      log('room.create', { code })
    }
    /**
     * 同一个 peerId 的重连：**顶掉旧连接**，而不是当成新占位。
     *
     * 旧连接可能还挂在房间表里（StrictMode 双挂载、换 ROM 后重建客户端、真实网络抖动）。
     * 不处理的话，一个只有两个人的房间会判"房间已满"，而且旧连接残留的 ready 状态会一直
     * 卡着开局判定 —— 表现是"我什么都没做，界面却说房间满了"。
     */
    room.lastActivityAt = Date.now()
    const stale = room.peers.get(message.peer.peerId)
    if (stale) {
      // 同一条 socket 重发 hello（客户端换 ROM 后重新声明身份）也必须走这里：
      // 否则"我自己"会被算进占位人数，两个人就坐满的房间直接判"房间已满"。
      sessions.delete(stale.socket)
      room.peers.delete(message.peer.peerId)
      if (stale.socket !== socket) {
        try {
          stale.socket.close(4000, 'reconnect')
        } catch {
          // 已经断开：忽略
        }
      }
      log('room.reconnect', { code, peerId: message.peer.peerId, sameSocket: stale.socket === socket })
    }

    const wantsSpectator = message.role === 'spectator'
    const previousMember = room.members.get(message.peer.peerId)
    const players = [...room.peers.values()].filter((peer) => peer.role === 'player')
    const spectators = [...room.peers.values()].filter((peer) => peer.role === 'spectator')

    /**
     * 开局之后：
     *   - 原成员（同 peerId）可以回到原槽位继续中断的对局（重连/刷新）；
     *   - 缺席一个玩家时，新身份的玩家可以补位（关页重开的新标签页）；
     *   - 中途新观众、以及满员时的陌生人仍然拒绝（锁步副本需要从 0 帧开始，
     *     中途观战/加入需要快照同步，不在本任务范围）。
     */
    if (room.started) {
      if (wantsSpectator && !previousMember) {
        reject(socket, 'room', '对局已经开始：中途观战需要快照同步，暂不支持（等这一局结束再进）')
        return
      }
      if (!previousMember && players.length >= maxPeers) {
        reject(socket, 'room', '对局已经开始：中途加入需要快照同步，请等这一局结束')
        return
      }
      if (previousMember) {
        // 原成员回到原槽位；如果这个槽位已经被补位的人占着，就不能再挤进来
        const seatTaken = [...room.peers.values()].some(
          (peer) => peer.role === previousMember.role && peer.slot === previousMember.slot,
        )
        if (seatTaken) {
          reject(socket, 'full', '这个座位已经有玩家在继续对局')
          return
        }
        if (previousMember.role === 'spectator' && spectators.length >= maxSpectators) {
          // 观众重连不必补位玩家；原样回到观众席
          reject(socket, 'full', `观众席已满（最多 ${maxSpectators} 人）`)
          return
        }
      }
    } else {
      // 大厅阶段保持原有规则：只按客户端明确声明的角色分配，人数封顶。
      if (wantsSpectator) {
        if (spectators.length >= maxSpectators) {
          reject(socket, 'full', `观众席已满（最多 ${maxSpectators} 人）`)
          return
        }
      } else if (players.length >= maxPeers) {
        reject(socket, 'full', `房间已满（最多 ${maxPeers} 人），可以以观众身份加入`)
        return
      }
    }

    const usedSlots = new Set(players.map((peer) => peer.slot))
    const rejoinSeat =
      room.started && previousMember && wantsSpectator === (previousMember.role === 'spectator')
        ? previousMember
        : undefined
    const role: PeerRole = rejoinSeat
      ? rejoinSeat.role
      : room.started && !wantsSpectator
        ? 'player'
        : wantsSpectator
          ? 'spectator'
          : 'player'
    const slot: Slot = rejoinSeat ? rejoinSeat.slot : usedSlots.has(0) ? 1 : 0

    /**
     * 房主断线后由新补位的玩家接管房主身份（同一个 peerId 重连不会走到这里）：
     * 否则房间里永远指向一个已经不在的 peerId，重开/快照权威都会落空。
     */
    const hostPresent = room.peers.has(room.host)
    const becomesHost = !hostPresent && role === 'player' && slot === 0

    room.peers.set(message.peer.peerId, {
      peerId: message.peer.peerId,
      summary: message.peer,
      socket,
      // 观战者天然是"未准备"，也不参与开局判定；重连玩家的准备状态无关紧要
      ready: false,
      slot,
      role,
    })
    room.members.set(message.peer.peerId, { role, slot })
    if (becomesHost) room.host = message.peer.peerId
    sessions.set(socket, { room: code, peerId: message.peer.peerId })
    log('room.join', {
      code,
      peerId: message.peer.peerId,
      slot,
      role,
      rejoin: room.started,
    })

    // 通知所有人：有人加入/回到房间
    broadcastRoom(room)
    // 已开局房间的回归者：补发 start（刷新后的页面大厅状态是空的，但服务端仍记得这一局）
    if (room.started) {
      send(socket, {
        t: 'start',
        v: PROTOCOL_VERSION,
        startFrame: 0,
        inputDelay: 4,
        players: 2,
      })
    }
  }

  const handleReady = (socket: WebSocket, ready: boolean): void => {
    const session = sessions.get(socket)
    if (!session) return
    const room = rooms.get(session.room)
    if (!room) return
    // 开局后再改 ready 没有意义，只会重复下发 start
    if (room.started) return
    const peer = room.peers.get(session.peerId)
    if (!peer) return
    if (peer.role !== 'player') return
    peer.ready = ready
    // 只有玩家参与开局判定：观众没准备好这回事
    const all = [...room.peers.values()].filter((item) => item.role === 'player')
    const everyoneReady = all.length >= 2 && all.every((item) => item.ready)
    // 注意：凑齐 2 人不等于"已准备"。之前这里把 peers>=2 也算成 ready，
    // 导致大厅看不出谁准备了，双方都不知道该等谁。
    room.state = everyoneReady ? 'ready' : 'waiting'
    broadcastRoom(room)

    if (everyoneReady) {
      room.started = true
      room.state = 'playing'
      // 只保留真正参与这一局的成员（大厅阶段离开过的人不能凭旧 peerId 再挤进已开局房间）
      room.members = new Map(
        [...room.peers.values()].map((item) => [item.peerId, { role: item.role, slot: item.slot }]),
      )
      const start = {
        t: 'start' as const,
        v: PROTOCOL_VERSION,
        startFrame: 0,
        // 由房主在上层按实测 RTT 调整；MVP 给一个保守默认（跨城可用）
        inputDelay: 4,
        players: 2 as const,
      }
      for (const item of room.peers.values()) send(item.socket, start)
      roomsStarted += 1
      log('room.start', { code: room.code })
    }
  }

  /**
   * 换游戏：
   *   - 房主发 → 换掉房间目标，并把所有人置为"未准备"（换了游戏当然要重新确认）；
   *   - 受邀方发 → 只更新自己的 ROM 身份（他刚把本地 ROM 换成房主要求的那份）。
   * 对局开始后一律拒绝：中途换 ROM 必然 desync。
   */
  const handlePick = (socket: WebSocket, message: PickMessage): void => {
    const session = sessions.get(socket)
    if (!session) return
    const room = rooms.get(session.room)
    const peer = room?.peers.get(session.peerId)
    if (!room || !peer) return
    if (room.started) {
      reject(socket, 'room', '对局已经开始，无法换游戏')
      return
    }

    peer.summary = { ...peer.summary, romSha1: message.target.romSha1 }
    if (room.host === session.peerId) {
      room.target = message.target
      for (const item of room.peers.values()) item.ready = false
      room.state = 'waiting'
      log('room.retarget', { code: room.code, romSha1: message.target.romSha1.slice(0, 8) })
    }
    broadcastRoom(room)
  }

  /** 每连接的限速窗口（惰性重建，避免为每个连接存一个定时器） */
  /** 两个独立窗口：信令条数 + 中继字节数（见 DEFAULT_MAX_RELAY_BYTES_PER_WINDOW 的注释） */
  const rateState = new WeakMap<
    WebSocket,
    { windowStart: number; count: number; relayStart: number; relayBytes: number }
  >()

  wss.on('connection', (socket: WebSocket) => {
    // ws 在超过 maxPayload 时会直接抛 RangeError（连接被强制关闭）：
    // 必须自己接住，否则会成为未捕获异常把进程带崩。
    socket.on('error', (error) => {
      log('socket.error', { message: error instanceof Error ? error.message : String(error) })
      try {
        reject(socket, 'room', '消息超过允许大小，连接已关闭')
      } catch {
        // 忽略：连接可能已经不可写
      }
    })

    socket.on('message', (data: unknown, isBinary: boolean) => {
      // 限速：窗口内超量直接断开。放在最前面，二进制/超大帧也要计入（否则刷大包绕过）
      const now = Date.now()
      const rate = rateState.get(socket) ?? {
        windowStart: now,
        count: 0,
        relayStart: now,
        relayBytes: 0,
      }
      rateState.set(socket, rate)
      // 中继帧：看前 32 个字符就够判断类型，不必先解析整个 JSON
      /**
       * 判断是不是中继帧时要注意 `ws` 的默认行为：文本帧在这里**通常是 Buffer**，
       * 不是字符串。早先只处理了字符串，于是所有中继帧都被算进"信令条数"，
       * 开局一秒后就被限速断开（表现为"两边同时卡住，然后提示对方断线"）。
       */
      const payload = data as string | Buffer | ArrayBuffer | Buffer[]
      const buffer =
        typeof payload === 'string'
          ? null
          : Buffer.isBuffer(payload)
            ? payload
            : Array.isArray(payload)
              ? Buffer.concat(payload)
              : Buffer.from(payload)
      const size = buffer ? buffer.byteLength : String(data).length
      const preview = (buffer ? buffer.toString('utf8', 0, 32) : String(data)).slice(0, 32)
      const relayFrame = preview.includes('"t":"relay"')
      if (relayFrame) {
        if (now - rate.relayStart >= rateWindowMs) {
          rate.relayStart = now
          rate.relayBytes = 0
        }
        rate.relayBytes += size
        if (rate.relayBytes > maxRelayBytesPerWindow) {
          log('socket.rate_limited', { relayBytes: rate.relayBytes })
          socket.close(1008, 'relay flood')
          return
        }
      } else {
        if (now - rate.windowStart >= rateWindowMs) {
          rate.windowStart = now
          rate.count = 0
        }
        rate.count += 1
        if (rate.count > maxMessagesPerWindow) {
          log('socket.rate_limited', { count: rate.count })
          socket.close(1008, 'too many messages')
          return
        }
      }

      const session = sessions.get(socket)
      if (session) {
        const activeRoom = rooms.get(session.room)
        if (activeRoom) activeRoom.lastActivityAt = now
      }
      if (isBinary) {
        reject(socket, 'room', '本服务只接受 JSON 信令，不接受二进制数据')
        socket.close()
        return
      }
      const raw = typeof data === 'string' ? data : Buffer.from(data as Buffer).toString('utf8')
      if (Buffer.byteLength(raw, 'utf8') > maxBytes) {
        reject(socket, 'room', '消息过大')
        socket.close()
        return
      }

      let message
      try {
        message = decode(raw)
      } catch (error) {
        reject(socket, 'version', error instanceof Error ? error.message : '消息解析失败')
        return
      }

      switch (message.t) {
        case 'hello':
          handleHello(socket, message)
          return
        case 'ready':
          handleReady(socket, message.ready)
          return
        case 'pick':
          handlePick(socket, message)
          return
        case 'ping':
          // 回显 pong：客户端用它测量到服务器的 RTT（中继模式的延迟估计依赖它）
          send(socket, { t: 'pong', v: PROTOCOL_VERSION, id: message.id, at: message.at })
          return
        case 'relay': {
          // 中继转发（WebRTC 打不通时的降级路径）：只按 to 转发，不解析内容
          if (!session) return
          const room = rooms.get(session.room)
          const target = room?.peers.get(message.to)
          if (!target) return
          relayFrames += 1
          relayBytes += Buffer.byteLength(message.payload, 'utf8')
          send(target.socket, { ...message, from: session.peerId })
          return
        }
        case 'signal': {
          // WebRTC 信令转发：只转给指定对端，服务端不解析 data 内容
          if (!session) return
          const room = rooms.get(session.room)
          const target = room?.peers.get(message.to)
          if (!target) return
          send(target.socket, { ...message, from: session.peerId })
          return
        }
        case 'bye': {
          if (!session) return
          const room = rooms.get(session.room)
          if (!room) return
          room.lastActivityAt = Date.now()
          const peer = room.peers.get(session.peerId)
          room.peers.delete(session.peerId)
          for (const other of room.peers.values()) send(other.socket, { ...message, peerId: session.peerId })
          // 已开局的房间即使暂时没人也保留（靠 TTL 回收）：断线重连要能回到中断的对局
          if (room.peers.size === 0 && !room.started) rooms.delete(room.code)
          else broadcastRoom(room)
          log('room.leave', { code: room.code, peerId: session.peerId, known: Boolean(peer) })
          return
        }
        default:
          return
      }
    })

    socket.on('close', () => {
      const session = sessions.get(socket)
      if (!session) return
      const room = rooms.get(session.room)
      if (!room) return
      room.lastActivityAt = Date.now()
      room.peers.delete(session.peerId)
      sessions.delete(socket)
      for (const other of room.peers.values()) {
        send(other.socket, {
          t: 'bye',
          v: PROTOCOL_VERSION,
          peerId: session.peerId,
          // 走到这里说明连接是被动的（客户端已发过 bye 的话 peer 早就被移除了），
          // 所以对另一端来说是"意外断开"，需要走重连宽限。
          reason: 'disconnected',
        })
      }
      if (room.peers.size === 0 && !room.started) rooms.delete(room.code)
      else broadcastRoom(room)
    })
  })

  const stats = (): SignalingStats => {
    let peersActive = 0
    for (const room of rooms.values()) peersActive += room.peers.size
    return {
      uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
      roomsActive: rooms.size,
      peersActive,
      sockets: wss.clients.size,
      roomsCreated,
      roomsStarted,
      relayFrames,
      relayBytes,
      rejects,
    }
  }

  const close = () =>
    new Promise<void>((done) => {
      clearInterval(timer)
      for (const client of wss.clients) client.terminate()
      wss.close(() => done())
    })

  // 挂在现有服务器上：没有自己的 listening 事件，立刻可用
  if (options.attachTo) {
    return Promise.resolve({ port: options.port, rooms, sweep: cleanup, stats, close })
  }

  return new Promise((resolve, rejectPromise) => {
    wss.once('listening', () => {
      const address = wss.address()
      const port = typeof address === 'object' && address ? address.port : options.port
      resolve({ port, rooms, sweep: cleanup, stats, close })
    })
    wss.once('error', rejectPromise)
  })
}

/** 生成一段可复用的房间码（避免与现有房间撞车） */
export function allocateRoomCode(rooms: Map<string, Room>, random: () => number = Math.random): string {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const code = generateRoomCode(random)
    if (!rooms.has(code)) return code
  }
  return generateRoomCode(random)
}

export const newPeerId = (): string => randomUUID()
