import { describe, expect, it } from 'vitest'
import { createHmac } from 'node:crypto'
import { createTurnCredentialIssuer } from '../src/turn-credentials.ts'

describe('TURN 短时凭证签发', () => {
  it('credential = base64(HMAC-SHA1(secret, username))，coturn use-auth-secret 格式', () => {
    const issuer = createTurnCredentialIssuer('test-secret')
    const { username, credential, expiresAt } = issuer.issue('erg', 60_000)

    // username 形如 "<expiry-ts>:erg"，expiry 是 Unix 秒
    expect(username).toMatch(/^\d+:erg$/)
    const expected = createHmac('sha1', 'test-secret').update(username).digest('base64')
    expect(credential).toBe(expected)

    const now = Math.floor(Date.now() / 1000)
    expect(expiresAt).toBeGreaterThan(now + 50)
    expect(expiresAt).toBeLessThanOrEqual(now + 60)
  })

  it('不同 secret 不产生相同凭证（不能跨实例复用）', () => {
    const a = createTurnCredentialIssuer('secret-a').issue('erg', 60_000)
    const b = createTurnCredentialIssuer('secret-b').issue('erg', 60_000)
    expect(a.credential).not.toBe(b.credential)
  })

  it('凭证不携带房间/peer 身份（user 就是传入的固定值）', () => {
    const issuer = createTurnCredentialIssuer('secret')
    const { username } = issuer.issue('erg', 60_000)
    const [expiry, user] = username.split(':')
    expect(Number(expiry)).toBeGreaterThan(0)
    expect(user).toBe('erg')
  })
})
