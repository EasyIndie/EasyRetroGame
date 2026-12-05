import { describe, expect, it } from 'vitest'
import { PROTOCOL_VERSION, encode, type Transport } from '@erg/protocol'
import { createLoopbackPair } from '@erg/transport-loopback'
import {
  createRomReceiver,
  createRomSender,
  receiveRom,
  ROM_CHUNK_BYTES,
  sendRom,
} from '../src/rom-handoff.ts'

/**
 * ROM 直传的边界测试。
 *
 * 这是全项目唯一允许"ROM 字节离开设备"的路径，所以每条护栏都要有对应用例：
 * 完整性、指纹校验、接收方已有则拒收、拒绝则不传、缺块不交付。
 */
const romBytes = (size: number): Uint8Array =>
  Uint8Array.from({ length: size }, (_, index) => (index * 31 + 7) & 0xff)

const sha1Hex = async (bytes: Uint8Array): Promise<string> => {
  const digest = await crypto.subtle.digest('SHA-1', bytes as unknown as ArrayBuffer)
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** 等一个条件成立（异步校验是微任务链，需要等一拍） */
const waitFor = async (predicate: () => boolean, timeoutMs = 2000): Promise<void> => {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('等待超时')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

describe('ROM 直传', () => {
  it('小块 ROM：完整送达并通过指纹校验', async () => {
    const pair = createLoopbackPair()
    const bytes = romBytes(1024)
    const sha1 = await sha1Hex(bytes)
    let received: Uint8Array | null = null

    const receiver = createRomReceiver({
      transport: pair.b,
      hasRom: () => false,
      onReceived: (payload) => {
        received = payload.bytes
      },
    })
    const sender = createRomSender({ transport: pair.a, rom: { name: 'a.nes', sha1, bytes } })

    await waitFor(() => received !== null)
    expect([...(received ?? new Uint8Array())]).toEqual([...bytes])

    sender.dispose()
    receiver.dispose()
  })

  it('跨多块（> 16KB）也能拼回原样', async () => {
    const pair = createLoopbackPair()
    const bytes = romBytes(ROM_CHUNK_BYTES * 3 + 123)
    const sha1 = await sha1Hex(bytes)
    const received: Uint8Array[] = []
    const progress: number[] = []

    const receiver = createRomReceiver({
      transport: pair.b,
      hasRom: () => false,
      onProgress: (done) => progress.push(done),
      onReceived: (payload) => {
        received.push(payload.bytes)
      },
    })
    const sender = createRomSender({ transport: pair.a, rom: { name: 'big.nes', sha1, bytes } })

    await waitFor(() => received.length > 0)
    expect(received[0]?.byteLength).toBe(bytes.byteLength)
    expect([...(received[0] ?? new Uint8Array())].slice(0, 64)).toEqual([...bytes].slice(0, 64))
    expect(progress.at(-1)).toBe(4) // 4 块

    sender.dispose()
    receiver.dispose()
  })

  it('指纹不符：丢弃，不交给内核（G5）', async () => {
    const pair = createLoopbackPair()
    const bytes = romBytes(2048)
    let received = false
    const errors: string[] = []

    const receiver = createRomReceiver({
      transport: pair.b,
      hasRom: () => false,
      onReceived: () => {
        received = true
      },
      onError: (message) => errors.push(message),
    })
    // 故意报一个错的指纹
    const sender = createRomSender({ transport: pair.a, rom: { name: 'a.nes', sha1: 'b'.repeat(40), bytes } })

    await waitFor(() => errors.length > 0)
    expect(received).toBe(false)
    expect(errors[0]).toContain('校验失败')

    sender.dispose()
    receiver.dispose()
  })

  it('接收方已有同一份：回 already-have，发送方一个字节都不发', async () => {
    const pair = createLoopbackPair()
    const bytes = romBytes(4096)
    const sha1 = await sha1Hex(bytes)
    let sent = 0
    let settled: string | null = null

    const receiver = createRomReceiver({
      transport: pair.b,
      hasRom: () => true,
      onReceived: () => {
        throw new Error('不该收到数据')
      },
    })
    const sender = createRomSender({
      transport: pair.a,
      rom: { name: 'a.nes', sha1, bytes },
      onProgress: (done) => {
        sent = done
      },
      onSettled: (result) => {
        settled = result
      },
    })

    await waitFor(() => settled !== null)
    expect(settled).toBe('already-have')
    expect(sent).toBe(0)

    sender.dispose()
    receiver.dispose()
  })

  it('接收方拒绝：不传输', async () => {
    const pair = createLoopbackPair()
    const bytes = romBytes(1024)
    const sha1 = await sha1Hex(bytes)
    let sent = 0
    let settled: string | null = null

    const receiver = createRomReceiver({
      transport: pair.b,
      hasRom: () => false,
      confirm: () => false,
      onReceived: () => {
        throw new Error('不该收到数据')
      },
    })
    const sender = createRomSender({
      transport: pair.a,
      rom: { name: 'a.nes', sha1, bytes },
      onProgress: (done) => {
        sent = done
      },
      onSettled: (result) => {
        settled = result
      },
    })

    await waitFor(() => settled !== null)
    expect(settled).toBe('declined')
    expect(sent).toBe(0)

    sender.dispose()
    receiver.dispose()
  })
})

describe('ROM 直传 · 传输护栏', () => {
  const relayTransport = (): Transport => ({
    kind: 'relay',
    send() {},
    onMessage() {
      return () => {}
    },
    close() {},
  })

  it('中继传输在模块边界直接拒绝（G1，不依赖 UI 判断）', async () => {
    const relay = relayTransport()
    const rom = { name: 'a.nes', sha1: 'a'.repeat(40), bytes: romBytes(64) }
    expect(() => createRomSender({ transport: relay, rom })).toThrow(/中继/)
    expect(() => createRomReceiver({ transport: relay, hasRom: () => false, onReceived: () => {} })).toThrow(
      /中继/,
    )
    await expect(sendRom(relay, rom)).rejects.toThrow(/中继/)
    await expect(receiveRom(relay)).rejects.toThrow(/中继/)
  })

  it('TURN/WebRTC relay 路径也必须被识别为不可直传', async () => {
    const turnLike: Transport & { readonly hasRelay: boolean } = {
      kind: 'webrtc',
      hasRelay: true,
      send() {},
      onMessage() {
        return () => {}
      },
      close() {},
    }
    const rom = { name: 'a.nes', sha1: 'a'.repeat(40), bytes: romBytes(64) }
    expect(() => createRomSender({ transport: turnLike, rom })).toThrow(/中继/)
    await expect(sendRom(turnLike, rom)).rejects.toThrow(/中继/)
  })

  it('对方声明的 bytes/chunks 不合法时拒绝接收（不能信任对端分配内存）', async () => {
    const pair = createLoopbackPair()
    const errors: string[] = []
    const receiver = createRomReceiver({
      transport: pair.b,
      hasRom: () => false,
      onReceived: () => {
        throw new Error('不该接收非法 offer')
      },
      onError: (message) => errors.push(message),
    })

    pair.a.send(
      encode({
        t: 'rom-offer',
        v: PROTOCOL_VERSION,
        romSha1: 'a'.repeat(40),
        name: 'evil.nes',
        bytes: 2 ** 31,
        chunks: 1,
      }),
    )
    await waitFor(() => errors.length > 0)
    expect(errors[0]).toContain('不合法')
    receiver.dispose()
  })
})
