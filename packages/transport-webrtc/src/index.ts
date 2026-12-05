export * from './relay.ts'
/**
 * WebRTC 传输：DataChannel + 信令交换。
 *
 * 设计：
 *  - 只依赖一个极小的 `SignalingChannel` 抽象（发/收 SignalPayload），
 *    因此可以在没有真实 WS 的测试里注入假信令；
 *  - 主机（host）创建两条 DataChannel 并发 offer；受邀者（guest）应答：
 *    `erg-rel` 可靠有序（ROM/控制），`erg-io` 不可靠无序（仅输入包，消除 SCTP 队头阻塞）；
 *  - 建链前的消息先入队，连上后按序补发（避免"开始游戏"的早到消息丢失）；
 *  - 内置 RTT/丢包采样（来自 `getStats()`），供 HUD 与自适应延迟使用。
 */
import type { SignalPayload, Transport } from '@erg/protocol'

export const TRANSPORT_KIND = 'webrtc' as const

export interface SignalingChannel {
  send(payload: SignalPayload): void
  onSignal(handler: (payload: SignalPayload) => void): () => void
}

export type CandidateAddressKind = 'mdns' | 'private' | 'virtual' | 'public' | 'unknown'
export type ConnectionPath = 'lan' | 'wan' | 'relay' | 'virtual' | 'unknown'

/** 根据 ICE 实际选中的候选对推断链路类型；只用于诊断，不能用来做安全/功能开关。 */
export function classifyCandidateAddress(address: string | null | undefined): CandidateAddressKind {
  const raw = address?.trim()
  if (!raw) return 'unknown'
  const value = raw.startsWith('[') ? raw.slice(1, raw.indexOf(']')) : raw
  if (!value) return 'unknown'
  if (value.endsWith('.local')) return 'mdns'

  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(value)) {
    const [a, b] = value.split('.').map(Number) as [number, number, number, number]
    // Clash/Surge 等代理常用的 fake-IP / benchmark 段
    if (a === 198 && (b === 18 || b === 19)) return 'virtual'
    // CGNAT / Tailscale 等覆盖网常用的共享地址段
    if (a === 100 && b >= 64 && b <= 127) return 'virtual'
    if (a === 10) return 'private'
    if (a === 172 && b >= 16 && b <= 31) return 'private'
    if (a === 192 && b === 168) return 'private'
    if (a === 169 && b === 254) return 'private'
    if (a === 127) return 'private'
    if (a === 0) return 'unknown'
    return 'public'
  }

  if (value.includes(':')) {
    const lower = value.toLowerCase()
    if (lower === '::' || lower === '::1') return 'private'
    // ULA / link-local；不是公网地址，但不一定是同一个局域网
    if (/^f[cd]/.test(lower) || /^fe[89ab]/.test(lower)) return 'private'
    return 'public'
  }

  return 'unknown'
}

export interface CandidatePair {
  localType: string
  localAddress: string
  remoteType: string
  remoteAddress: string
}

/** 把选中的 candidate pair 归成用户能理解的链路类型。 */
export function classifyConnectionPath(
  local: Pick<CandidatePair, 'localType' | 'localAddress'> | undefined,
  remote: Pick<CandidatePair, 'remoteType' | 'remoteAddress'> | undefined,
): ConnectionPath {
  if (local?.localType === 'relay' || remote?.remoteType === 'relay') return 'relay'
  const localKind = classifyCandidateAddress(local?.localAddress)
  const remoteKind = classifyCandidateAddress(remote?.remoteAddress)
  if (localKind === 'virtual' || remoteKind === 'virtual') return 'virtual'

  /**
   * 局域网证据：
   *   - 私有地址 / mDNS；
   *   - 或者 host 候选的地址被 mDNS 隐藏（stats 里为空），但对端是私有 srflx。
   * 不能把“地址为空”单独当成公网，否则局域网 STUN 会被误标成公网。
   */
  const localIsLan =
    localKind === 'private' ||
    localKind === 'mdns' ||
    (local?.localType === 'host' && localKind === 'unknown')
  const remoteIsLan =
    remoteKind === 'private' ||
    remoteKind === 'mdns' ||
    (remote?.remoteType === 'host' && remoteKind === 'unknown')
  if (localIsLan && remoteIsLan) return 'lan'

  const types = [local?.localType, remote?.remoteType]
  if (
    types.includes('srflx') ||
    types.includes('prflx') ||
    localKind === 'public' ||
    remoteKind === 'public'
  ) {
    return 'wan'
  }
  return 'unknown'
}

export interface ConnectionQuality {
  /** 往返时延（毫秒） */
  rttMs: number
  /** 抖动（毫秒，RTT 的标准差近似） */
  jitterMs: number
  /** 累计丢包数（重传计数差） */
  packetsLost: number
  /** 已收到消息数 */
  packetsReceived: number
  /** 实际选中的候选对推断出的链路类型 */
  path: ConnectionPath
}

export interface WebRtcTransportOptions {
  role: 'host' | 'guest'
  signaling: SignalingChannel
  iceServers?: RTCIceServer[]
  /** 创建 RTCPeerConnection 的工厂（测试可注入假实现） */
  createConnection?: (config: RTCConfiguration) => RTCPeerConnection
  onQuality?: (quality: ConnectionQuality) => void
  onStateChange?: (state: 'connecting' | 'connected' | 'disconnected' | 'failed') => void
  /** 等待连接建立的超时（毫秒） */
  connectTimeoutMs?: number
}

export interface WebRtcTransport extends Transport {
  readonly kind: typeof TRANSPORT_KIND
  readonly state: 'connecting' | 'connected' | 'disconnected' | 'failed'
  /** DataChannel 发送缓冲积压（ROM 分块背压用） */
  readonly bufferedAmount: number
  /**
   * 实际选中的候选对是否是 TURN relay。
   *
   * 对 ROM 直传是硬护栏：TURN 是服务器中继，ROM 字节不能从这条链路走。
   * 只有确认选中 relay 才为 true；P2P 直连不会误伤。
   */
  readonly hasRelay: boolean
  /** 建立连接（host 发起 offer，guest 等待） */
  connect(): Promise<void>
  /**
   * 断线重连：host 重建 DataChannel 并带 `iceRestart:true` 重新 offer；guest 等待新 offer。
   * 成功后状态回到 connected，会话层再通过 snapshot-request 追帧对齐。
   */
  restart(): Promise<void>
  /** 断开 */
  close(): void
  /** 诊断：本地候选类型统计与连接状态（UI 展示用） */
  readonly diagnostics: {
    candidateTypes: Record<string, number>
    /** 本地 host 候选里出现代理/VPN 虚拟网卡（198.18/15、100.64/10） */
    hasVirtualHost: boolean
    /** 本地 host 候选只有 mDNS 地址：浏览器隐藏了物理网卡，无法直接判断是否 TUN */
    hasOnlyMdnsHost: boolean
    /** 当前实际选中的候选对推断出的链路类型 */
    path: ConnectionPath
    connectionState: RTCPeerConnectionState
    iceConnectionState: RTCIceConnectionState
    iceGatheringState: RTCIceGatheringState
  }
}

/**
 * 默认 ICE：多个 STUN 提高打洞成功率。
 *
 * 说明：跨设备（尤其手机热点/不同网段）通常需要 STUN，严格 NAT 下还需要 TURN。
 * 可用 `?ice=` 覆盖：
 *   ?ice=none                      → 只用 host 候选（同机/同网段排查用）
 *   ?ice=stun:your.stun:3478       → 指定 STUN
 *   ?ice=turn:host:3478|user|cred  → 指定 TURN（多条用逗号分隔）
 */
export const DEFAULT_ICE_SERVERS: RTCIceServer[] = [
  { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
  { urls: 'stun:stun.cloudflare.com:3478' },
]

/** 应用自带 STUN 的默认 UDP 端口；部署时改端口需要同步前端 `?ice=` 或重新构建。 */
export const DEFAULT_STUN_PORT = 3478

/**
 * 同源局域网 STUN。
 *
 * 页面从 `game.home` 打开时，STUN 也访问 `stun:game.home:3478`；
 * 这里只推导地址，不假设一定可达。若部署没有开放 UDP，ICE 会继续用其他候选。
 */
export function localStunServer(hostname: string | undefined, port = DEFAULT_STUN_PORT): RTCIceServer[] {
  const host = hostname?.trim()
  if (!host) return []
  const normalized = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host
  return [{ urls: `stun:${normalized}:${port}` }]
}

export function parseIceServers(spec: string | null, extra: RTCIceServer[] = []): RTCIceServer[] {
  if (!spec) return [...extra, ...DEFAULT_ICE_SERVERS]
  if (spec === 'none') return []
  const servers: RTCIceServer[] = []
  for (const raw of spec.split(',')) {
    const entry = raw.trim()
    if (!entry) continue
    const [url, username, credential] = entry.split('|')
    if (!url) continue
    servers.push(username ? { urls: url, username, credential: credential ?? '' } : { urls: url })
  }
  return servers
}

export interface TurnCredentialResponse {
  urls: string[]
  username: string
  credential: string
  ttl: number
}

/**
 * 从同源服务获取短时 TURN 凭证（coturn REST API 格式），转成 RTCIceServer。
 *
 * 失败（未配置 TURN / 网络问题 / 非预期响应）返回空数组：TURN 是增强，不是必需。
 * 用可注入的 fetchImpl 便于单测（Node 环境无浏览器 fetch）。
 */
export async function fetchTurnIceServers(
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<RTCIceServer[]> {
  try {
    const response = await fetchImpl('/turn-cred', { cache: 'no-store' })
    if (!response.ok) return []
    const data = (await response.json()) as Partial<TurnCredentialResponse>
    if (
      !Array.isArray(data.urls) ||
      typeof data.username !== 'string' ||
      typeof data.credential !== 'string'
    ) {
      return []
    }
    const urls = data.urls.filter((url): url is string => typeof url === 'string' && url.startsWith('turn:'))
    if (urls.length === 0) return []
    return [{ urls, username: data.username, credential: data.credential }]
  } catch {
    return []
  }
}

export function createWebRtcTransport(options: WebRtcTransportOptions): WebRtcTransport {
  const createConnection =
    options.createConnection ?? ((config: RTCConfiguration) => new RTCPeerConnection(config))
  const pc = createConnection({ iceServers: options.iceServers ?? DEFAULT_ICE_SERVERS })

  let channel: RTCDataChannel | null = null
  /** 输入包专用通道（不可靠无序）；若浏览器不支持部分可靠则保持 null，输入回落可靠通道 */
  let ioChannel: RTCDataChannel | null = null
  let state: WebRtcTransport['state'] = 'connecting'
  const outbox: string[] = []
  /** 输入包独立积压队列（与可靠通道分开，避免被 ROM 大块传输的背压拖住） */
  const ioOutbox: string[] = []
  const handlers = new Set<(payload: string) => void>()
  const rttSamples: number[] = []
  let packetsReceived = 0
  let packetsLost = 0
  let closed = false
  /**
   * 断线后的发送上限：对端消失时 DataChannel 不会立刻抛错，send 全部落进 outbox。
   * 不设上限的话每帧几十字节会一直累积（长局可到几十 MB），且永远等不到 flush。
   * 超出后丢最旧的：输入包本身有冗余，丢旧比 OOM 好。
   */
  const MAX_OUTBOX = 600
  /** 可靠有序通道：ROM 直传、哈希、delay、pause/bye 等控制消息 */
  const RELIABLE_LABEL = 'erg-rel'
  /** 不可靠无序通道：只有输入包（丢包靠 3 帧冗余 + resend 自愈） */
  const IO_LABEL = 'erg-io'
  /** 输入包判定：encode 是 JSON.stringify 且 `t` 恒为首个键，前缀匹配足够（与信令服务判定 relay 同法） */
  const isInputMessage = (payload: string): boolean => payload.slice(0, 32).includes('"t":"input"')

  const setState = (next: WebRtcTransport['state']): void => {
    if (state === next) return
    state = next
    options.onStateChange?.(next)
  }

  const flush = (): void => {
    if (!channel || channel.readyState !== 'open') return
    while (outbox.length > 0) {
      const payload = outbox.shift()!
      try {
        channel.send(payload)
      } catch {
        outbox.unshift(payload)
        break
      }
    }
  }

  const flushIo = (): void => {
    if (!ioChannel || ioChannel.readyState !== 'open') return
    while (ioOutbox.length > 0) {
      const payload = ioOutbox.shift()!
      try {
        ioChannel.send(payload)
      } catch {
        ioOutbox.unshift(payload)
        break
      }
    }
  }

  const attachChannel = (dc: RTCDataChannel): void => {
    dc.binaryType = 'arraybuffer'
    // 两条通道共用同一套 handler：会话层不关心消息从哪条通道来
    dc.onmessage = (event) => {
      packetsReceived += 1
      if (typeof event.data !== 'string') {
        // 协议层只走文本；二进制一律丢弃（防止被当作文件通道）
        packetsLost += 1
        return
      }
      for (const handler of handlers) handler(event.data)
    }
    // 输入通道：不可靠无序，打开后只冲刷积压，不影响 connected 状态（可靠通道说了算）
    if (dc.label === IO_LABEL) {
      ioChannel = dc
      dc.onopen = () => flushIo()
      dc.onclose = () => {}
      dc.onerror = () => {}
      return
    }
    channel = dc
    dc.onopen = () => {
      if (channel !== dc) return
      setState('connected')
      flush()
    }
    dc.onclose = () => {
      if (channel !== dc) return
      setState('disconnected')
    }
    dc.onerror = () => {
      if (channel !== dc) return
      setState('failed')
    }
  }

  // --- 连接协商 ---
  //
  // 顺序很重要：**先挂事件再协商**。
  // 之前先 `createOffer()` 再挂 `onicecandidate`，导致最早的一批 candidate 被丢弃，
  // 结果是连接永远停在 connecting（实测卡在"正在建立 P2P 连接…"）。
  pc.onicecandidate = (event) => {
    const candidate = event.candidate
    if (!candidate) return
    const type = /typ (\w+)/.exec(candidate.candidate)?.[1] ?? 'unknown'
    candidateTypes[type] = (candidateTypes[type] ?? 0) + 1
    const address = candidate.address || candidate.candidate.split(' ')[4] || ''
    if (type === 'host') {
      hostCandidateCount += 1
      const kind = classifyCandidateAddress(address)
      if (kind === 'virtual') hasVirtualHost = true
      if (kind === 'mdns') mdnsHostCount += 1
    }
    options.signaling.send({
      kind: 'ice',
      candidate: candidate.candidate,
      sdpMid: candidate.sdpMid ?? null,
      sdpMLineIndex: candidate.sdpMLineIndex ?? null,
    })
  }
  pc.ondatachannel = (event) => attachChannel(event.channel)
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === 'connected') setState('connected')
    else if (pc.connectionState === 'failed') setState('failed')
    else if (pc.connectionState === 'disconnected') setState('disconnected')
  }

  /** 在 setRemoteDescription 之前到达的候选先缓存，之后补加（否则全部被丢弃） */
  const pendingCandidates: RTCIceCandidateInit[] = []
  let remoteDescriptionSet = false
  /** 诊断信息：候选类型统计，用于判断是否需要 TURN */
  const candidateTypes: Record<string, number> = {}
  /** 本地 host 里是否只有代理/VPN 的虚拟网卡；用于给出可操作的失败提示 */
  let hasVirtualHost = false
  let hostCandidateCount = 0
  let mdnsHostCount = 0
  let connectionPath: ConnectionPath = 'unknown'
  let relaySelected = false

  const negotiationQueue: Promise<void>[] = []
  options.signaling.onSignal((payload) => {
    // 串行处理信令，避免 answer 与 ice 竞争导致 setRemoteDescription 状态错乱
    negotiationQueue.push(
      (async () => {
        try {
          if (payload.kind === 'offer') {
            await pc.setRemoteDescription({ type: 'offer', sdp: payload.sdp })
            remoteDescriptionSet = true
            const answer = await pc.createAnswer()
            await pc.setLocalDescription(answer)
            options.signaling.send({ kind: 'answer', sdp: answer.sdp ?? '' })
          } else if (payload.kind === 'answer') {
            await pc.setRemoteDescription({ type: 'answer', sdp: payload.sdp })
            remoteDescriptionSet = true
          } else if (payload.kind === 'ice') {
            const init: RTCIceCandidateInit = { candidate: payload.candidate }
            if (payload.sdpMid !== null) init.sdpMid = payload.sdpMid
            if (payload.sdpMLineIndex !== null) init.sdpMLineIndex = payload.sdpMLineIndex
            if (!remoteDescriptionSet) {
              // 关键：offer/answer 还没设好时 addIceCandidate 会失败，必须排队
              pendingCandidates.push(init)
            } else {
              await pc.addIceCandidate(init)
            }
          }
          if (remoteDescriptionSet && pendingCandidates.length > 0) {
            const queued = pendingCandidates.splice(0, pendingCandidates.length)
            for (const init of queued) await pc.addIceCandidate(init)
          }
        } catch {
          // 单个信令失败不应中断整体连接（可能是重复/过期的 candidate）
        }
      })(),
    )
  })

  /**
   * 房主侧：重建 DataChannel 并发起（重）协商。
   *
   * 初次建链用普通 offer；断线重连用 `iceRestart: true` 让 ICE 换一套凭证重新打洞。
   * 受邀方不需要主动发 offer：它通过常驻的 onSignal 应答房主的新 offer，
   * 新 DataChannel 经 ondatachannel 自动挂接。
   */
  const hostNegotiate = async (iceRestart: boolean): Promise<void> => {
    attachChannel(pc.createDataChannel(RELIABLE_LABEL, { ordered: true }))
    try {
      attachChannel(pc.createDataChannel(IO_LABEL, { ordered: false, maxRetransmits: 0 }))
    } catch {
      // 浏览器不支持部分可靠通道：ioChannel 保持 null，输入回落可靠通道
    }
    const offer = await pc.createOffer(iceRestart ? { iceRestart: true } : undefined)
    await pc.setLocalDescription(offer)
    options.signaling.send({ kind: 'offer', sdp: offer.sdp ?? '' })
  }

  void (async () => {
    try {
      if (options.role === 'host') await hostNegotiate(false)
    } catch {
      setState('failed')
    }
  })()

  // --- 质量采样 ---
  let qualityTimer: ReturnType<typeof setInterval> | undefined
  const sampleQuality = async (): Promise<void> => {
    try {
      const stats = await pc.getStats()
      const reports = new Map<string, Record<string, unknown>>()
      stats.forEach((report) => {
        const row = report as unknown as Record<string, unknown>
        if (typeof row.id === 'string') reports.set(row.id, row)
        if (row.type === 'candidate-pair' && row.state === 'succeeded' && row.currentRoundTripTime) {
          const rtt = Number(row.currentRoundTripTime) * 1000
          rttSamples.push(rtt)
          if (rttSamples.length > 20) rttSamples.shift()
        }
      })

      // 优先用 transport.selectedCandidatePairId；部分实现只给 nominated/succeeded pair。
      let pair: Record<string, unknown> | undefined
      for (const row of reports.values()) {
        if (row.type === 'transport' && typeof row.selectedCandidatePairId === 'string') {
          pair = reports.get(row.selectedCandidatePairId)
          if (pair) break
        }
      }
      if (!pair) {
        for (const row of reports.values()) {
          if (row.type !== 'candidate-pair' || row.state !== 'succeeded') continue
          if (!pair || row.nominated === true) pair = row
        }
      }
      if (pair && typeof pair.localCandidateId === 'string' && typeof pair.remoteCandidateId === 'string') {
        const local = reports.get(pair.localCandidateId)
        const remote = reports.get(pair.remoteCandidateId)
        if (local && remote) {
          connectionPath = classifyConnectionPath(
            { localType: String(local.candidateType ?? ''), localAddress: String(local.address ?? '') },
            { remoteType: String(remote.candidateType ?? ''), remoteAddress: String(remote.address ?? '') },
          )
          if (connectionPath === 'relay') relaySelected = true
        }
      }

      if (rttSamples.length > 0) {
        const mean = rttSamples.reduce((sum, value) => sum + value, 0) / rttSamples.length
        const variance = rttSamples.reduce((sum, value) => sum + (value - mean) ** 2, 0) / rttSamples.length
        options.onQuality?.({
          rttMs: mean,
          jitterMs: Math.sqrt(variance),
          packetsLost,
          packetsReceived,
          path: connectionPath,
        })
      }
    } catch {
      // getStats 失败不影响传输
    }
  }

  const transport: WebRtcTransport = {
    kind: TRANSPORT_KIND,
    get state() {
      return state
    },

    async connect() {
      const timeoutMs = options.connectTimeoutMs ?? 25000
      const deadline = Date.now() + timeoutMs
      while (state === 'connecting' && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      if (state !== 'connected') {
        const types =
          Object.entries(candidateTypes)
            .map(([type, count]) => `${type}×${count}`)
            .join(' / ') || '未收集到候选'
        throw new Error(
          `P2P 连接超时（${Math.round(timeoutMs / 1000)}s）。本地候选：${types}；连接状态：${pc.connectionState}/${pc.iceConnectionState}。`,
        )
      }
      // 必须在 resolve 前拿到 selected candidate pair：ROM 直传紧接着 connect 后开始，
      // 如果这里不采样，TURN relay 可能被误判成 P2P 并放行 ROM。
      await sampleQuality()
      qualityTimer ??= setInterval(() => void sampleQuality(), 2000)
    },

    async restart() {
      if (closed) throw new Error('传输已关闭')
      setState('connecting')
      // 房主重建 DataChannel 并带 iceRestart 重新 offer；受邀方只等新 offer 到达
      if (options.role === 'host') await hostNegotiate(true)
      const timeoutMs = options.connectTimeoutMs ?? 25000
      const deadline = Date.now() + timeoutMs
      while (state === 'connecting' && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      if (state !== 'connected') {
        throw new Error(`重连超时（${Math.round(timeoutMs / 1000)}s）`)
      }
      await sampleQuality()
    },

    send(payload: string) {
      if (closed) throw new Error('传输已关闭')
      // 输入包走不可靠无序通道（丢包靠冗余自愈）；其余走可靠有序通道。
      // ioChannel 为 null 时（不支持部分可靠）回落可靠通道。
      if (isInputMessage(payload) && ioChannel !== null) {
        if (ioChannel.readyState === 'open') {
          try {
            ioChannel.send(payload)
            return
          } catch {
            // 落到队列
          }
        }
        if (ioOutbox.length >= MAX_OUTBOX) ioOutbox.shift()
        ioOutbox.push(payload)
        return
      }
      if (channel?.readyState === 'open') {
        try {
          channel.send(payload)
          return
        } catch {
          // 落到队列
        }
      }
      if (outbox.length >= MAX_OUTBOX) outbox.shift()
      outbox.push(payload)
    },

    onMessage(handler) {
      handlers.add(handler)
      return () => handlers.delete(handler)
    },

    get bufferedAmount() {
      return channel?.bufferedAmount ?? 0
    },

    get hasRelay() {
      // 极端情况下 getStats 还没给出 selected pair：只要本地存在 relay candidate 且路径未知，
      // 也按 relay 处理，宁可拒绝 ROM 直传也不能让字节从 TURN 走。
      return (
        relaySelected ||
        connectionPath === 'relay' ||
        (connectionPath === 'unknown' && (candidateTypes['relay'] ?? 0) > 0)
      )
    },

    get diagnostics() {
      return {
        candidateTypes: { ...candidateTypes },
        hasVirtualHost,
        hasOnlyMdnsHost: hostCandidateCount > 0 && mdnsHostCount === hostCandidateCount,
        path: connectionPath,
        connectionState: pc.connectionState,
        iceConnectionState: pc.iceConnectionState,
        iceGatheringState: pc.iceGatheringState,
      }
    },

    close() {
      closed = true
      if (qualityTimer) clearInterval(qualityTimer)
      try {
        channel?.close()
      } catch {
        // 忽略
      }
      try {
        ioChannel?.close()
      } catch {
        // 忽略
      }
      try {
        pc.close()
      } catch {
        // 忽略
      }
      setState('disconnected')
      handlers.clear()
      outbox.length = 0
      ioOutbox.length = 0
    },
  }

  return transport
}
