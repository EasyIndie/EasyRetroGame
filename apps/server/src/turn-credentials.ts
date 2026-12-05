/**
 * TURN 短时凭证签发（coturn 的 REST API 格式，见 RFC 8489 附录 / coturn `use-auth-secret`）。
 *
 * 为什么需要：静态 `user=` 凭证一旦泄漏就等于开放中继；短时凭证带过期时间戳，
 * coturn 校验 `now < expiry` + HMAC，过期自动失效。
 *
 * 格式：
 *   username   = "<expiry-ts>:<user>"
 *   credential = base64( HMAC-SHA1(secret, username) )
 *
 * 本模块只签发、不落地任何房间/用户身份；`user` 固定为 `erg`，避免可追踪信息。
 */
import { createHmac } from 'node:crypto'

export interface TurnCredential {
  username: string
  credential: string
  /** Unix 时间戳（秒） */
  expiresAt: number
}

export interface TurnCredentialIssuer {
  issue(user: string, ttlMs: number): TurnCredential
}

export function createTurnCredentialIssuer(secret: string): TurnCredentialIssuer {
  return {
    issue(user: string, ttlMs: number): TurnCredential {
      const expiresAt = Math.floor(Date.now() / 1000) + Math.max(1, Math.ceil(ttlMs / 1000))
      const username = `${expiresAt}:${user}`
      const credential = createHmac('sha1', secret).update(username).digest('base64')
      return { username, credential, expiresAt }
    },
  }
}
