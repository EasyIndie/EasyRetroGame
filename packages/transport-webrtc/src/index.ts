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
  /** 建立连接（host 发起 offer，guest 等待） */
  connect(): Promise<void>
  /** 断开 */
  close(): void
}

const DEFAULT_ICE: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }]

export function createWebRtcTransport(options: WebRtcTransportOptions): WebRtcTransport {
  const createConnection =
    options.createConnection ?? ((config: RTCConfiguration) => new RTCPeerConnection(config))
  const pc = createConnection({ iceServers: options.iceServers ?? DEFAULT_ICE })

  let channel: RTCDataChannel | null = null
  let state: WebRtcTransport['state'] = 'connecting'
  const outbox: string[] = []
  const handlers = new Set<(payload: string) => void>()
  const rttSamples: number[] = []
  let packetsReceived = 0
  let packetsLost = 0
  let closed = false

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

  const negotiationQueue: Promise<void>[] = []
  options.signaling.onSignal((payload) => {
    // 串行处理信令，避免 answer 与 ice 竞争导致 setRemoteDescription 状态错乱
    negotiationQueue.push(
      (async () => {
        try {
          if (payload.kind === 'offer') {
            await pc.setRemoteDescription({ type: 'offer', sdp: payload.sdp })
            const answer = await pc.createAnswer()
            await pc.setLocalDescription(answer)
            options.signaling.send({ kind: 'answer', sdp: answer.sdp ?? '' })
          } else if (payload.kind === 'answer') {
            await pc.setRemoteDescription({ type: 'answer', sdp: payload.sdp })
          } else if (payload.kind === 'ice') {
            const init: RTCIceCandidateInit = { candidate: payload.candidate }
            if (payload.sdpMid !== null) init.sdpMid = payload.sdpMid
            if (payload.sdpMLineIndex !== null) init.sdpMLineIndex = payload.sdpMLineIndex
            await pc.addIceCandidate(init)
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
      const timeoutMs = options.connectTimeoutMs ?? 15000
      const deadline = Date.now() + timeoutMs
      while (state === 'connecting' && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      if (state !== 'connected') throw new Error('WebRTC 连接超时（可能需要 TURN 中继）')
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
      outbox.push(payload)
    },

    onMessage(handler) {
      handlers.add(handler)
      return () => handlers.delete(handler)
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
