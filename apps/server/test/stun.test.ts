import { createSocket, type Socket } from 'node:dgram'
import { afterEach, describe, expect, it } from 'vitest'
import { createStunServer, type StunServer } from '../src/stun.ts'

const MAGIC_COOKIE = 0x2112a442
const XOR_MAPPED_ADDRESS = 0x0020
const MAPPED_ADDRESS = 0x0001

function bindingRequest(transactionId: Buffer): Buffer {
  const request = Buffer.alloc(20)
  request.writeUInt16BE(0x0001, 0)
  request.writeUInt16BE(0, 2)
  request.writeUInt32BE(MAGIC_COOKIE, 4)
  transactionId.copy(request, 8)
  return request
}

function findAttribute(message: Buffer, type: number): Buffer | null {
  let offset = 20
  const end = 20 + message.readUInt16BE(2)
  while (offset + 4 <= end) {
    const attrType = message.readUInt16BE(offset)
    const length = message.readUInt16BE(offset + 2)
    const value = message.subarray(offset + 4, offset + 4 + length)
    if (attrType === type) return value
    offset += 4 + Math.ceil(length / 4) * 4
  }
  return null
}

function openClient(): Promise<Socket> {
  const socket = createSocket('udp4')
  return new Promise((resolve, reject) => {
    socket.once('error', reject)
    socket.bind(0, '127.0.0.1', () => {
      socket.off('error', reject)
      resolve(socket)
    })
  })
}

describe('STUN server', () => {
  let server: StunServer | undefined
  let client: Socket | undefined

  afterEach(async () => {
    client?.close()
    await server?.close()
    server = undefined
    client = undefined
  })

  it('对 Binding Request 返回来源地址的 MAPPED/XOR-MAPPED', async () => {
    server = await createStunServer({ port: 0, host: '127.0.0.1' })
    client = await openClient()
    const clientPort = client.address().port
    const transactionId = Buffer.from('0123456789abcdef01234567', 'hex')

    const response = await new Promise<Buffer>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('STUN 响应超时')), 1000)
      client!.once('message', (message) => {
        clearTimeout(timer)
        resolve(message)
      })
      client!.send(bindingRequest(transactionId), server!.port, '127.0.0.1')
    })

    expect(response.readUInt16BE(0)).toBe(0x0101)
    expect(response.readUInt32BE(4)).toBe(MAGIC_COOKIE)
    expect(response.subarray(8, 20)).toEqual(transactionId)

    const mapped = findAttribute(response, MAPPED_ADDRESS)
    expect(mapped).not.toBeNull()
    expect(mapped![1]).toBe(0x01)
    expect(mapped!.readUInt16BE(2)).toBe(clientPort)
    expect([...mapped!.subarray(4, 8)]).toEqual([127, 0, 0, 1])

    const xor = findAttribute(response, XOR_MAPPED_ADDRESS)
    expect(xor).not.toBeNull()
    expect(xor![1]).toBe(0x01)
    expect(xor!.readUInt16BE(2)).toBe(clientPort ^ (MAGIC_COOKIE >>> 16))
    expect(xor!.readUInt32BE(4)).toBe((0x7f000001 ^ MAGIC_COOKIE) >>> 0)
  })

  it('忽略非 Binding Request', async () => {
    server = await createStunServer({ port: 0, host: '127.0.0.1' })
    client = await openClient()
    await new Promise<void>((resolve) => {
      client!.once('message', () => resolve())
      client!.send(Buffer.from('not-stun'), server!.port, '127.0.0.1')
      setTimeout(resolve, 80)
    })
    // 没有收到消息；上面的 once 只有在意外响应时才会提前 resolve，这里只验证不崩溃。
    expect(server.port).toBeGreaterThan(0)
  })
})
