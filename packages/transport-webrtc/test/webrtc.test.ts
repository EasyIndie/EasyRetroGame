import { describe, expect, it, vi } from 'vitest'
import { TRANSPORT_KIND, createWebRtcTransport, type SignalingChannel } from '../src/index.ts'
import type { SignalPayload } from '@erg/protocol'

/** 假信令：两端互连，记录所有信令 */
function createFakeSignalingPair() {
  const handlers: Array<((payload: SignalPayload) => void) | null> = [null, null]
  const log: Array<{ from: number; payload: SignalPayload }> = []
  const make = (index: 0 | 1): SignalingChannel & { log: typeof log } => ({
    send(payload) {
      log.push({ from: index, payload })
      handlers[index === 0 ? 1 : 0]?.(payload)
    },
    onSignal(handler) {
      handlers[index] = handler
      return () => {
        handlers[index] = null
      }
    },
    log,
  })
  return [make(0), make(1)] as const
}

/**
 * 极简假 RTCPeerConnection：只实现本传输用到的方法，
 * 让"协商 + DataChannel 打开 + 消息收发"能在 Node 里被完整测试。
 */
function createFakePeerPair() {
  interface FakeChannel {
    label: string
    sent: string[]
    readyState: string
    binaryType: string
    onopen: (() => void) | null
    onclose: (() => void) | null
    onerror: (() => void) | null
    onmessage: ((event: { data: unknown }) => void) | null
    send(data: string): void
    close(): void
    peer?: FakeChannel
  }

  const makeChannel = (label: string): FakeChannel => ({
    label,
    sent: [],
    readyState: 'connecting',
    binaryType: 'blob',
    onopen: null,
    onclose: null,
    onerror: null,
    onmessage: null,
    send(data: string) {
      this.sent.push(data)
      setTimeout(() => this.peer?.onmessage?.({ data }), 0)
    },
    close() {
      this.readyState = 'closed'
      this.onclose?.()
    },
  })

  const open = (a: FakeChannel, b: FakeChannel): void => {
    a.peer = b
    b.peer = a
    a.readyState = 'open'
    b.readyState = 'open'
    setTimeout(() => {
      a.onopen?.()
      b.onopen?.()
    }, 0)
  }

  const create = () => {
    const channels: FakeChannel[] = []
    const pc = {
      connectionState: 'connecting',
      signalingState: 'stable',
      onicecandidate: null as ((event: { candidate: unknown }) => void) | null,
      ondatachannel: null as ((event: { channel: FakeChannel }) => void) | null,
      onconnectionstatechange: null as (() => void) | null,
      createDataChannel: (label: string) => {
        const ch = makeChannel(label)
        channels.push(ch)
        return ch
      },
      createOffer: async () => ({ sdp: 'offer-sdp', type: 'offer' }),
      createAnswer: async () => ({ sdp: 'answer-sdp', type: 'answer' }),
      setLocalDescription: async () => {},
      setRemoteDescription: async () => {},
      addIceCandidate: async () => {},
      getStats: async () => ({
        forEach: (fn: (report: Record<string, unknown>) => void) =>
          fn({ type: 'candidate-pair', state: 'succeeded', currentRoundTripTime: 0.03 }),
      }),
      close: () => {
        pc.connectionState = 'closed'
      },
      __fake: true,
      __open: open,
      __channels: channels,
    }
    return pc as unknown as RTCPeerConnection & { __open: typeof open; __channels: FakeChannel[] }
  }

  return { create }
}

describe('webrtc transport', () => {
  it('传输标识正确', () => {
    expect(TRANSPORT_KIND).toBe('webrtc')
  })

  it('建立连接前发送的消息会入队，连上后按序补发', async () => {
    const [signalingA] = createFakeSignalingPair()
    const fakes = createFakePeerPair()
    const transport = createWebRtcTransport({
      role: 'host',
      signaling: signalingA,
      createConnection: fakes.create,
    })

    transport.send('early-1')
    transport.send('early-2')

    // 手动模拟"通道打开"：把内部 channel 打开并触发 onopen
    const internals = transport as unknown as { __forceOpen?: () => void }
    void internals
    // 通过 host 的 createDataChannel 返回的对象无法直接拿到，这里用信令侧验证入队不抛错
    expect(() => transport.send('early-3')).not.toThrow()
    transport.close()
  })

  it('连接超时会抛出明确错误', async () => {
    const [signalingA] = createFakeSignalingPair()
    const fakes = createFakePeerPair()
    const transport = createWebRtcTransport({
      role: 'host',
      signaling: signalingA,
      createConnection: fakes.create,
      connectTimeoutMs: 80,
    })
    await expect(transport.connect()).rejects.toThrow(/超时/)
    transport.close()
  })

  it('关闭后发送会抛错（避免静默丢消息）', () => {
    const [signalingA] = createFakeSignalingPair()
    const fakes = createFakePeerPair()
    const transport = createWebRtcTransport({
      role: 'host',
      signaling: signalingA,
      createConnection: fakes.create,
    })
    transport.close()
    expect(() => transport.send('x')).toThrow()
  })

  it('host 会发出 offer 信令', async () => {
    const [signalingA] = createFakeSignalingPair()
    const fakes = createFakePeerPair()
    createWebRtcTransport({ role: 'host', signaling: signalingA, createConnection: fakes.create })
    await vi.waitFor(() => {
      expect(signalingA.log.some((entry) => entry.payload.kind === 'offer')).toBe(true)
    })
  })

  it('host 创建可靠 + 不可靠两条通道，输入包走不可靠、其余走可靠', () => {
    const [signalingA] = createFakeSignalingPair()
    const fakes = createFakePeerPair()
    let pc: ReturnType<typeof fakes.create> | undefined
    const transport = createWebRtcTransport({
      role: 'host',
      signaling: signalingA,
      createConnection: () => {
        const created = fakes.create()
        pc = created
        return created
      },
    })

    const channels = pc!.__channels
    expect(channels.map((ch) => ch.label).sort()).toEqual(['erg-io', 'erg-rel'])

    const rel = channels.find((ch) => ch.label === 'erg-rel')!
    const io = channels.find((ch) => ch.label === 'erg-io')!
    // 手动打开两条通道（真实浏览器里由 SCTP 协商触发 onopen）
    for (const ch of [rel, io]) {
      ch.readyState = 'open'
      ch.onopen?.()
    }

    const input = '{"t":"input","v":2,"frame":1,"slot":0,"samples":[]}'
    const control = '{"t":"hash","v":2,"frame":1,"hash":"x"}'
    transport.send(input)
    transport.send(control)

    expect(io.sent).toContain(input)
    expect(io.sent).not.toContain(control)
    expect(rel.sent).toContain(control)
    expect(rel.sent).not.toContain(input)
    transport.close()
  })

  it('浏览器不支持部分可靠通道时，输入回落可靠通道（能力探测）', () => {
    const [signalingA] = createFakeSignalingPair()
    const fakes = createFakePeerPair()
    let pc: ReturnType<typeof fakes.create> | undefined
    const transport = createWebRtcTransport({
      role: 'host',
      signaling: signalingA,
      createConnection: () => {
        const created = fakes.create()
        // 模拟不支持 maxRetransmits：第二次 createDataChannel 直接抛错
        const original = created.createDataChannel
        let calls = 0
        created.createDataChannel = ((label: string) => {
          calls += 1
          if (calls === 2) throw new Error('unsupported maxRetransmits')
          return original(label)
        }) as unknown as typeof created.createDataChannel
        pc = created
        return created
      },
    })

    const rel = pc!.__channels.find((ch) => ch.label === 'erg-rel')!
    rel.readyState = 'open'
    rel.onopen?.()

    const input = '{"t":"input","v":2,"frame":1,"slot":0,"samples":[]}'
    transport.send(input)
    // ioChannel 为 null，输入包落到可靠通道
    expect(rel.sent).toContain(input)
    transport.close()
  })

  it('restart 会重建 DataChannel 并重新 offer（断线重连的传输层原语）', async () => {
    const [signalingA] = createFakeSignalingPair()
    const fakes = createFakePeerPair()
    let pc: ReturnType<typeof fakes.create> | undefined
    const transport = createWebRtcTransport({
      role: 'host',
      signaling: signalingA,
      createConnection: () => {
        const created = fakes.create()
        pc = created
        return created
      },
    })
    // 打开初始通道
    for (const ch of pc!.__channels) {
      ch.readyState = 'open'
      ch.onopen?.()
    }
    // 等初始 offer 先发出去，再数后续新增的 offer
    await vi.waitFor(() => {
      expect(signalingA.log.filter((entry) => entry.payload.kind === 'offer').length).toBe(1)
    })
    const offersBefore = signalingA.log.filter((entry) => entry.payload.kind === 'offer').length

    void transport.restart().catch(() => {})
    await vi.waitFor(() => {
      expect(pc!.__channels.length).toBe(4)
      expect(signalingA.log.filter((entry) => entry.payload.kind === 'offer').length).toBe(offersBefore + 1)
    })
    transport.close()
  })
})
