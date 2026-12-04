/**
 * 极简 STUN Binding 服务（RFC 5389）。
 *
 * 为什么需要它：Chrome 默认把 WebRTC 的 host candidate 隐藏成 mDNS（`xxxx.local`）。
 * 在部分局域网里（macOS 防火墙 stealth、AP 隔离、企业网）mDNS 解析不出去，
 * 两端就只剩公网 srflx 候选，P2P 直接失败。
 *
 * 局域网内再放一个 STUN 服务后，浏览器通过它拿到的 srflx 地址就是
 * `192.168.x.x`（服务器看到的源地址），无需依赖 mDNS，也不需要 TURN 转发。
 *
 * 边界：
 *   - 只做 Binding Request → Success Response；
 *   - 不认证、不分配中继、不读取/转发任何游戏数据；
 *   - 响应只发给请求来源，按源 IP 限速；
 *   - UDP 4 only（当前局域网/公网路径够用）。
 */
import { createSocket, type RemoteInfo } from 'node:dgram'

const MAGIC_COOKIE = 0x2112a442
const BINDING_REQUEST = 0x0001
const BINDING_SUCCESS = 0x0101
const ATTR_MAPPED_ADDRESS = 0x0001
const ATTR_XOR_MAPPED_ADDRESS = 0x0020
const MAX_PACKET_BYTES = 512

export interface StunServerOptions {
  /** 0 = 让系统分配端口（测试用） */
  port?: number
  host?: string
  /** 同一来源 IP 在窗口内最多响应多少次 */
  maxRequestsPerWindow?: number
  windowMs?: number
  onLog?: (event: string, detail?: Record<string, unknown>) => void
}

export interface StunServer {
  readonly port: number
  close(): Promise<void>
}

function ipv4ToInt(address: string): number {
  const parts = address.split('.').map(Number)
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return 0
  }
  return ((parts[0]! << 24) | (parts[1]! << 16) | (parts[2]! << 8) | parts[3]!) >>> 0
}

/** 只接受结构完整的 Binding Request；其他 UDP 包直接丢。 */
function isBindingRequest(message: Buffer): boolean {
  if (message.length < 20 || message.length > MAX_PACKET_BYTES) return false
  if (message.readUInt16BE(0) !== BINDING_REQUEST) return false
  if (message.readUInt32BE(4) !== MAGIC_COOKIE) return false
  const length = message.readUInt16BE(2)
  if (length % 4 !== 0 || message.length < 20 + length) return false
  return true
}

function attribute(type: number, value: Buffer): Buffer {
  const out = Buffer.alloc(4 + value.length)
  out.writeUInt16BE(type, 0)
  out.writeUInt16BE(value.length, 2)
  value.copy(out, 4)
  return out
}

function buildBindingSuccess(request: Buffer, remote: RemoteInfo): Buffer {
  const port = remote.port
  const address = ipv4ToInt(remote.address)

  const mapped = Buffer.alloc(8)
  mapped[1] = 0x01 // IPv4
  mapped.writeUInt16BE(port, 2)
  mapped.writeUInt32BE(address, 4)

  const xor = Buffer.alloc(8)
  xor[1] = 0x01 // IPv4
  xor.writeUInt16BE(port ^ (MAGIC_COOKIE >>> 16), 2)
  xor.writeUInt32BE((address ^ MAGIC_COOKIE) >>> 0, 4)

  const attrs = [attribute(ATTR_MAPPED_ADDRESS, mapped), attribute(ATTR_XOR_MAPPED_ADDRESS, xor)]
  const bodyLength = attrs.reduce((sum, item) => sum + item.length, 0)
  const response = Buffer.alloc(20 + bodyLength)
  response.writeUInt16BE(BINDING_SUCCESS, 0)
  response.writeUInt16BE(bodyLength, 2)
  response.writeUInt32BE(MAGIC_COOKIE, 4)
  request.copy(response, 8, 8, 20)
  let offset = 20
  for (const item of attrs) {
    item.copy(response, offset)
    offset += item.length
  }
  return response
}

export async function createStunServer(options: StunServerOptions = {}): Promise<StunServer> {
  const port = options.port ?? 3478
  const host = options.host ?? '0.0.0.0'
  const maxRequests = options.maxRequestsPerWindow ?? 240
  const windowMs = options.windowMs ?? 2000
  const socket = createSocket('udp4')
  const rate = new Map<string, { start: number; count: number }>()

  const limited = (address: string): boolean => {
    const now = Date.now()
    const entry = rate.get(address)
    if (!entry || now - entry.start >= windowMs) {
      rate.set(address, { start: now, count: 1 })
      // 防止大量来源把 Map 撑大；只清过期项，不做全量扫描
      if (rate.size > 4096) {
        for (const [key, value] of rate) if (now - value.start >= windowMs) rate.delete(key)
      }
      return false
    }
    entry.count += 1
    return entry.count > maxRequests
  }

  const onMessage = (message: Buffer, remote: RemoteInfo): void => {
    if (!isBindingRequest(message) || limited(remote.address)) return
    const response = buildBindingSuccess(message, remote)
    socket.send(response, remote.port, remote.address, (error) => {
      if (error) options.onLog?.('stun.send_error', { message: error.message })
    })
  }

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => {
      socket.close()
      reject(error)
    }
    socket.once('error', onError)
    socket.bind(port, host, () => {
      socket.off('error', onError)
      resolve()
    })
  })

  socket.on('message', onMessage)
  socket.on('error', (error) => options.onLog?.('stun.socket_error', { message: error.message }))

  return {
    get port() {
      const address = socket.address()
      return typeof address === 'object' ? address.port : port
    },
    close: () =>
      new Promise<void>((resolve) => {
        socket.close(() => resolve())
      }),
  }
}
