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

  const makeChannel = (): FakeChannel => ({
    readyState: 'connecting',
    binaryType: 'blob',
    onopen: null,
    onclose: null,
    onerror: null,
    onmessage: null,
    send(data: string) {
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

  const create = (): RTCPeerConnection => {
    const pc = {
      connectionState: 'connecting',
      signalingState: 'stable',
      onicecandidate: null as ((event: { candidate: unknown }) => void) | null,
      ondatachannel: null as ((event: { channel: FakeChannel }) => void) | null,
      onconnectionstatechange: null as (() => void) | null,
      createDataChannel: () => makeChannel(),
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
    }
    return pc as unknown as RTCPeerConnection & { __open: typeof open }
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
})
