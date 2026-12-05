import { describe, expect, it } from 'vitest'
import { fetchTurnIceServers } from '../src/index.ts'

const mockFetch = (status: number, body: unknown) =>
  (async () => ({
    ok: status >= 200 && status < 300,
    json: async () => body,
  })) as unknown as typeof fetch

describe('fetchTurnIceServers', () => {
  it('把 /turn-cred 响应转成 RTCIceServer', async () => {
    const servers = await fetchTurnIceServers(
      mockFetch(200, {
        urls: ['turn:game.example:3478?transport=udp'],
        username: '123:erg',
        credential: 'abc',
      }),
    )
    expect(servers).toEqual([
      { urls: ['turn:game.example:3478?transport=udp'], username: '123:erg', credential: 'abc' },
    ])
  })

  it('过滤非 turn: 的 url', async () => {
    const servers = await fetchTurnIceServers(
      mockFetch(200, { urls: ['turn:a:3478', 'stun:x:3478', 'not-a-url'], username: 'u', credential: 'c' }),
    )
    expect(servers).toHaveLength(1)
    expect(servers[0]!.urls).toEqual(['turn:a:3478'])
  })

  it('未配置 TURN（404）或响应异常时返回空数组', async () => {
    expect(await fetchTurnIceServers(mockFetch(404, { error: 'TURN not configured' }))).toEqual([])
    expect(await fetchTurnIceServers(mockFetch(200, {}))).toEqual([])
    expect(
      await fetchTurnIceServers((async () => {
        throw new Error('network')
      }) as unknown as typeof fetch),
    ).toEqual([])
  })
})
