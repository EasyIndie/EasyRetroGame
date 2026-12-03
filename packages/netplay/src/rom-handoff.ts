/**
 * ROM 直传（房主 → 受邀方）。
 *
 * 这是全项目唯一允许"ROM 字节离开设备"的路径，所以边界写在这里并且**只在这里**：
 *
 *  1. 只跑在客户端之间（WebRTC DataChannel / 本机广播）。中继模式由**本模块**直接拒绝，
 *     因为中继是经我们的服务器转发（ADR 0003 G1）。调用方的 UI 判断只是提前告知，
 *     真正的护栏在这里，防止未来重构绕开 UI 把 ROM 塞进中继。
 *  2. 发送方同意由 UI 的「准备并发送 ROM」按钮表达（ADR 0003 第六次修订）。
 *  3. 接收方完成校验后才把字节交出去；**不落盘**（不碰 IndexedDB）。
 *  4. 收完立刻算 SHA-1，与房间目标不符就丢弃并报错（G5）。
 *
 * 纯逻辑 + 传输注入，所以能在 node 里用 loopback 传输完整测试。
 */
import { decode, encode, PROTOCOL_VERSION } from '@erg/protocol'
import type { Transport } from '@erg/protocol'

/** 16KB/块：DataChannel 单条建议 ≤16KB，避免 SCTP 分片抖动；320KB 的 ROM ≈ 20 块 */
export const ROM_CHUNK_BYTES = 16 * 1024

/** 发送端最多允许 DataChannel 积压这么多字节，超过就等它排空（避免 4MB ROM 一次性塞满缓冲） */
export const ROM_SEND_BUFFER_LIMIT = 256 * 1024

/** 与 @erg/rom 的导入上限保持一致（4MB）；接收端不能相信对端声明的任意大小 */
export const MAX_ROM_BYTES = 4 * 1024 * 1024

/**
 * ROM 传输的唯一硬护栏（G1）。
 *
 * - relay：字节会经服务器转发，直接拒绝；
 * - fanout：房主同时连玩家 + 观众时会出现，只要**任一**成员是 relay 就不允许，
 *   否则 send() 会把块发给那条中继连接（这是比“当前链路”更严格的判断）。
 */
export function assertRomSafeTransport(transport: Transport): void {
  const hasRelay =
    transport.kind === 'relay' || (transport as Transport & { readonly hasRelay?: boolean }).hasRelay === true
  if (hasRelay) {
    throw new Error('ROM 直传不能走中继（那会让服务器转发 ROM 字节）')
  }
}

function isValidOffer(offer: { sha1: string; name: string; bytes: number; chunks: number }): boolean {
  if (!/^[0-9a-f]{40}$/.test(offer.sha1)) return false
  if (offer.name.length === 0 || offer.name.length > 128) return false
  if (!Number.isInteger(offer.bytes) || offer.bytes <= 16 || offer.bytes > MAX_ROM_BYTES) return false
  const expected = Math.ceil(offer.bytes / ROM_CHUNK_BYTES)
  return Number.isInteger(offer.chunks) && offer.chunks === expected
}

export interface RomPayload {
  name: string
  sha1: string
  bytes: Uint8Array
}

export interface RomSenderOptions {
  transport: Transport
  rom: RomPayload
  /** 发送进度（已发块 / 总块） */
  onProgress?(sent: number, total: number): void
  onError?(message: string): void
  /** 对方拒绝或已完成 */
  onSettled?(result: 'accepted' | 'declined' | 'already-have'): void
}

export interface RomReceiverOptions {
  transport: Transport
  /** 本机已有同一份指纹时直接拒绝传输（0 字节，省带宽） */
  hasRom(sha1: string): boolean
  /**
   * 用户是否接受（默认接受）。返回 false 则回 decline。
   * UI 用它做"房主要发给你《X》，接收吗？"。
   */
  confirm?(offer: { name: string; bytes: number; chunks: number }): boolean | Promise<boolean>
  /** 收完并通过 SHA-1 校验 */
  onReceived(rom: RomPayload): void
  onProgress?(received: number, total: number): void
  onError?(message: string): void
}

export interface RomHandoff {
  dispose(): void
}

const toBase64 = (bytes: Uint8Array): string => {
  let binary = ''
  const step = 0x8000
  for (let index = 0; index < bytes.length; index += step) {
    binary += String.fromCharCode(...bytes.subarray(index, index + step))
  }
  return btoa(binary)
}

const fromBase64 = (text: string): Uint8Array => {
  const binary = atob(text)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

/** 发送端：等对方 accept 后按块推送 */
export function createRomSender(options: RomSenderOptions): RomHandoff {
  const { transport, rom } = options
  assertRomSafeTransport(transport)
  const chunks = Math.max(1, Math.ceil(rom.bytes.byteLength / ROM_CHUNK_BYTES))
  let sent = 0
  let started = false
  let disposed = false

  const bufferedAmount = (): number =>
    (transport as Transport & { readonly bufferedAmount?: number }).bufferedAmount ?? 0
  const waitForDrain = async (): Promise<void> => {
    while (!disposed && bufferedAmount() > ROM_SEND_BUFFER_LIMIT) {
      await new Promise((resolve) => setTimeout(resolve, 16))
    }
  }

  const off = transport.onMessage((raw) => {
    if (disposed) return
    let message
    try {
      message = decode(raw)
    } catch {
      return
    }
    if (message.t !== 'rom-accept') return
    if (message.reason === 'already-have') {
      clearInterval(retry)
      options.onSettled?.('already-have')
      return
    }
    if (!message.accept) {
      clearInterval(retry)
      options.onSettled?.('declined')
      return
    }
    options.onSettled?.('accepted')
    if (started) return
    started = true
    clearInterval(retry)
    // 大 ROM（4MB ≈ 250 块）不能在一次同步循环里全部塞进 DataChannel 缓冲：
    // 每 8 块让出一次事件循环，让网络层有机会真正发送/触发 bufferedAmountLow。
    void (async () => {
      for (let index = 0; index < chunks; index += 1) {
        if (disposed) return
        await waitForDrain()
        if (disposed) return
        const slice = rom.bytes.subarray(index * ROM_CHUNK_BYTES, (index + 1) * ROM_CHUNK_BYTES)
        try {
          transport.send(
            encode({
              t: 'rom-chunk',
              v: PROTOCOL_VERSION,
              index,
              data: toBase64(slice),
            }),
          )
          sent += 1
          options.onProgress?.(sent, chunks)
        } catch (cause) {
          options.onError?.(cause instanceof Error ? cause.message : String(cause))
          return
        }
        if (index % 8 === 7) await new Promise((resolve) => setTimeout(resolve, 0))
      }
    })()
  })

  // 先报意图（只带元信息，不带内容）
  const sendOffer = (): void => {
    transport.send(
      encode({
        t: 'rom-offer',
        v: PROTOCOL_VERSION,
        romSha1: rom.sha1,
        name: rom.name,
        bytes: rom.bytes.byteLength,
        chunks,
      }),
    )
  }
  try {
    sendOffer()
  } catch (cause) {
    options.onError?.(cause instanceof Error ? cause.message : String(cause))
  }

  /**
   * 重发 offer，直到对方回应。
   *
   * 为什么必须重发：接收方是**用户点了"接收"之后**才开始监听的，
   * 那时第一条 offer 早就过去了（DataChannel/广播都没有回放）。
   * 不重发就会两边干等：发送方"等对方接受…"、接收方"正在接收 0/N 块"。
   */
  const retry = setInterval(() => {
    if (started || disposed) return
    try {
      sendOffer()
    } catch {
      // 通道已关闭：等 dispose 收尾
    }
  }, 1500)

  return {
    dispose() {
      disposed = true
      clearInterval(retry)
      off()
    },
  }
}

/** 接收端：收齐 → 拼字节 → 校验 SHA-1 → 交出（内存态） */
export function createRomReceiver(options: RomReceiverOptions): RomHandoff {
  const { transport } = options
  assertRomSafeTransport(transport)
  let offer: { sha1: string; name: string; bytes: number; chunks: number } | null = null
  const parts = new Map<number, Uint8Array>()
  let done = false
  let disposed = false

  const off = transport.onMessage((raw) => {
    if (disposed) return
    let message
    try {
      message = decode(raw)
    } catch {
      return
    }

    if (message.t === 'rom-offer') {
      const candidate = {
        sha1: message.romSha1,
        name: message.name,
        bytes: message.bytes,
        chunks: message.chunks,
      }
      if (!isValidOffer(candidate)) {
        options.onError?.('对方发来的文件信息不合法，已拒绝接收')
        return
      }
      offer = candidate
      const reply = (accept: boolean, reason?: 'declined' | 'already-have'): void => {
        transport.send(
          encode({
            t: 'rom-accept',
            v: PROTOCOL_VERSION,
            accept,
            ...(reason ? { reason } : {}),
          }),
        )
      }
      if (options.hasRom(message.romSha1)) {
        reply(false, 'already-have')
        options.onError?.('本机已有同一份 ROM，不需要接收')
        return
      }
      Promise.resolve(
        options.confirm?.({ name: message.name, bytes: message.bytes, chunks: message.chunks }) ?? true,
      )
        .then((accepted) => {
          if (disposed) return
          reply(accepted, accepted ? undefined : 'declined')
          if (!accepted) options.onError?.('你拒绝了这次传输')
        })
        .catch(() => reply(false, 'declined'))
      return
    }

    if (message.t !== 'rom-chunk' || !offer) return
    if (!Number.isInteger(message.index) || message.index < 0 || message.index >= offer.chunks) return
    if (parts.has(message.index)) return
    let part: Uint8Array
    try {
      part = fromBase64(message.data)
    } catch {
      options.onError?.('收到的数据块损坏')
      return
    }
    if (part.byteLength > ROM_CHUNK_BYTES) {
      options.onError?.('收到的数据块过大，已拒绝')
      return
    }
    parts.set(message.index, part)
    options.onProgress?.(parts.size, offer.chunks)
    if (parts.size < offer.chunks || done) return

    // 收齐：按序拼接（一定校验块数，缺块会让长度对不上）
    const total = offer.bytes
    const assembled = new Uint8Array(total)
    let offset = 0
    for (let index = 0; index < offer.chunks; index += 1) {
      const part = parts.get(index)
      if (!part) {
        options.onError?.(`缺少第 ${index} 块，传输不完整`)
        return
      }
      assembled.set(part.subarray(0, Math.max(0, Math.min(part.byteLength, total - offset))), offset)
      offset += part.byteLength
    }
    if (offset !== total) {
      options.onError?.(`长度不符：期望 ${total} 字节，实际 ${offset} 字节`)
      return
    }
    done = true
    void (async () => {
      const sha1 = await sha1Hex(assembled)
      if (disposed) return
      if (sha1 !== offer?.sha1) {
        // 校验失败：丢弃，绝不交给内核（G5）
        options.onError?.('校验失败：收到的文件与房间要求的不是同一份')
        return
      }
      options.onReceived({ name: offer?.name ?? 'rom.nes', sha1, bytes: assembled })
    })()
  })

  return {
    dispose() {
      disposed = true
      off()
    },
  }
}

/** 用 WebCrypto 算 SHA-1（与 @erg/rom 的计算方式一致；这里避免跨包依赖浏览器细节） */
async function sha1Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-1', bytes as unknown as ArrayBuffer)
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** 传输超时：局域网几秒足够；跨网 P2P 320KB 也就几百毫秒，给足余量即可 */
export const ROM_HANDOFF_TIMEOUT_MS = 30_000

export interface ReceiveRomOptions {
  hasRom?(sha1: string): boolean
  timeoutMs?: number
  onProgress?(done: number, total: number): void
}

/**
 * 在**已建好的**传输上收一份 ROM，收齐校验后 resolve。
 *
 * 为什么不用 UI 手动点：P2P 建链必须两端几乎同时构造（房主发 offer、受邀方等 offer），
 * 让用户分别点"发送/接收"必然错开——第一条 offer 早就在没人监听时飞过去了。
 * 所以改由"双方点准备 → 服务端下发 start → 两端同时建链 → 自动传输"。
 */
export function receiveRom(transport: Transport, options: ReceiveRomOptions = {}): Promise<RomPayload> {
  const timeoutMs = options.timeoutMs ?? ROM_HANDOFF_TIMEOUT_MS
  try {
    assertRomSafeTransport(transport)
  } catch (cause) {
    return Promise.reject(cause)
  }
  return new Promise<RomPayload>((resolve, reject) => {
    let settled = false
    const finish = (fn: () => void): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      handoff.dispose()
      fn()
    }
    const timer = setTimeout(() => {
      finish(() => reject(new Error('等待对方发送 ROM 超时（P2P 未建链或对方未响应）')))
    }, timeoutMs)

    const handoff = createRomReceiver({
      transport,
      hasRom: options.hasRom ?? (() => false),
      onProgress: options.onProgress ?? (() => {}),
      onReceived: (rom) => {
        // 回一条"我收到了"，房主据此继续开局
        try {
          transport.send(encode({ t: 'rom-complete', v: PROTOCOL_VERSION, ok: true }))
        } catch {
          // 通道可能已关闭；不影响本地开局
        }
        finish(() => resolve(rom))
      },
      onError: (message) => finish(() => reject(new Error(message))),
    })
  })
}

export interface SendRomOptions {
  timeoutMs?: number
  onProgress?(sent: number, total: number): void
}

/**
 * 在**已建好的**传输上把 ROM 推给对方，等对方回 `rom-complete` 才 resolve。
 *
 * 对方本机已有同一份时会回 already-have，这里当作"无需发送"直接放行。
 */
export function sendRom(transport: Transport, rom: RomPayload, options: SendRomOptions = {}): Promise<void> {
  const timeoutMs = options.timeoutMs ?? ROM_HANDOFF_TIMEOUT_MS
  try {
    assertRomSafeTransport(transport)
  } catch (cause) {
    return Promise.reject(cause)
  }
  return new Promise<void>((resolve, reject) => {
    let settled = false
    const finish = (fn: () => void): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      off()
      sender.dispose()
      fn()
    }
    const timer = setTimeout(() => {
      finish(() => reject(new Error('对方没有回应 ROM 传输（可能网络受限，或对方没在等）')))
    }, timeoutMs)

    const off = transport.onMessage((raw) => {
      let message
      try {
        message = decode(raw)
      } catch {
        return
      }
      if (message.t === 'rom-complete') finish(() => resolve())
    })

    const sender = createRomSender({
      transport,
      rom,
      onProgress: options.onProgress ?? (() => {}),
      onSettled: (result) => {
        // 对方已有：不需要传
        if (result === 'already-have') finish(() => resolve())
        if (result === 'declined') finish(() => reject(new Error('对方拒绝接收 ROM')))
      },
      onError: (message) => finish(() => reject(new Error(message))),
    })
  })
}
