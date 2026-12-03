export * from './relay.ts'
/**
 * WebRTC 传输：DataChannel + 信令交换。
 *
 * 设计：
 *  - 只依赖一个极小的 `SignalingChannel` 抽象（发/收 SignalPayload），
 *    因此可以在没有真实 WS 的测试里注入假信令；
 *  - 主机（host）创建 DataChannel 并发 offer；受邀者（guest）应答；
 *  - 建链前的消息先入队，连上后按序补发（避免"开始游戏"的早到消息丢失）；
 *  - 内置 RTT/丢包采样（来自 `getStats()`），供 HUD 与自适应延迟使用。
 */
import type { SignalPayload, Transport } from '@erg/protocol'

export const TRANSPORT_KIND = 'webrtc' as const

export interface SignalingChannel {
  send(payload: SignalPayload): void
  onSignal(handler: (payload: SignalPayload) => void): () => void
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
  /** 建立连接（host 发起 offer，guest 等待） */
  connect(): Promise<void>
  /** 断开 */
  close(): void
  /** 诊断：本地候选类型统计与连接状态（UI 展示用） */
  readonly diagnostics: {
    candidateTypes: Record<string, number>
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

export function parseIceServers(spec: string | null): RTCIceServer[] {
  if (!spec) return DEFAULT_ICE_SERVERS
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

export function createWebRtcTransport(options: WebRtcTransportOptions): WebRtcTransport {
  const createConnection =
    options.createConnection ?? ((config: RTCConfiguration) => new RTCPeerConnection(config))
  const pc = createConnection({ iceServers: options.iceServers ?? DEFAULT_ICE_SERVERS })

  let channel: RTCDataChannel | null = null
  let state: WebRtcTransport['state'] = 'connecting'
  const outbox: string[] = []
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

  const attachChannel = (dc: RTCDataChannel): void => {
    channel = dc
    dc.binaryType = 'arraybuffer'
    dc.onopen = () => {
      setState('connected')
      flush()
    }
    dc.onclose = () => setState('disconnected')
    dc.onerror = () => setState('failed')
    dc.onmessage = (event) => {
      packetsReceived += 1
      if (typeof event.data !== 'string') {
        // 协议层只走文本；二进制一律丢弃（防止被当作文件通道）
        packetsLost += 1
        return
      }
      for (const handler of handlers) handler(event.data)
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

  void (async () => {
    try {
      if (options.role === 'host') {
        attachChannel(pc.createDataChannel('erg', { ordered: true }))
        const offer = await pc.createOffer()
        await pc.setLocalDescription(offer)
        options.signaling.send({ kind: 'offer', sdp: offer.sdp ?? '' })
      }
    } catch {
      setState('failed')
    }
  })()

  // --- 质量采样 ---
  let qualityTimer: ReturnType<typeof setInterval> | undefined
  const sampleQuality = async (): Promise<void> => {
    try {
      const stats = await pc.getStats()
      stats.forEach((report) => {
        if (report.type === 'candidate-pair' && report.state === 'succeeded' && report.currentRoundTripTime) {
          const rtt = report.currentRoundTripTime * 1000
          rttSamples.push(rtt)
          if (rttSamples.length > 20) rttSamples.shift()
        }
        if (report.type === 'data-channel') {
          // 保留：某些浏览器会提供 messageSent/messageReceived
        }
      })
      if (rttSamples.length > 0) {
        const mean = rttSamples.reduce((sum, value) => sum + value, 0) / rttSamples.length
        const variance = rttSamples.reduce((sum, value) => sum + (value - mean) ** 2, 0) / rttSamples.length
        options.onQuality?.({
          rttMs: mean,
          jitterMs: Math.sqrt(variance),
          packetsLost,
          packetsReceived,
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
          `P2P 连接超时（${Math.round(timeoutMs / 1000)}s）。本地候选：${types}；连接状态：${pc.connectionState}/${pc.iceConnectionState}。` +
            (candidateTypes.relay
              ? ''
              : '没有 relay 候选说明当前没有 TURN 服务器，严格 NAT 或跨网段会失败。'),
        )
      }
      qualityTimer ??= setInterval(() => void sampleQuality(), 2000)
    },

    send(payload: string) {
      if (closed) throw new Error('传输已关闭')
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

    get diagnostics() {
      return {
        candidateTypes: { ...candidateTypes },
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
        pc.close()
      } catch {
        // 忽略
      }
      setState('disconnected')
      handlers.clear()
      outbox.length = 0
    },
  }

  return transport
}
