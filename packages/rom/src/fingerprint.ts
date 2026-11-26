/**
 * ROM 指纹：用 Web Crypto 的 SHA-1（浏览器与 Node 都有，无需第三方库）。
 *
 * 用途只有一个：**联机握手时确认双方用的是同一份 ROM**（ADR 0003）。
 * 指纹只在内存与 IndexedDB 本地键中使用，永不上传、永不入库到本仓库。
 */
export async function computeRomSha1(rom: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle
  if (!subtle) {
    throw new Error('缺少 Web Crypto（需要 https 或 localhost 等安全上下文）')
  }
  // subtle.digest 需要独立缓冲，避免把调用方的 view 传进去
  const copy = new Uint8Array(rom.byteLength)
  copy.set(rom)
  const digest = await subtle.digest('SHA-1', copy)
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** 短指纹（16 位）：给 UI 显示，不用于任何校验逻辑。 */
export function shortFingerprint(sha1: string): string {
  return sha1.slice(0, 16)
}
