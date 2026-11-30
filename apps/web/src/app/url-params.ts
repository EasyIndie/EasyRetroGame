/**
 * 落地页 URL 参数解析（纯函数）。
 *
 * 这个页面的 URL 同时承担三种角色：邀请链接、内置游戏直达、调试开关。
 * 解析规则以前散在 `App` 的 5 个 `useMemo` 里，且每个都自己 `new URLSearchParams`，
 * 出错的表现是"邀请链接点开进错房间/进不去"——最难现场复现的一类。
 */

export interface UrlParams {
  /** 邀请码（6 位，自动转大写并丢掉非法字符） */
  room: string
  /** 邀请要求的目标 ROM 指纹 */
  romSha1: string
  /** 邀请链接里带的文件名（只是提示，判定始终靠指纹） */
  romName: string
  /** 内置免费游戏 id（受邀方无需任何文件） */
  game: string
  /** 以观众身份加入（只看不打：不占玩家位、不需要手柄） */
  spectate: boolean
}

/** 房间码：只保留 A-Z0-9，并统一大写（用户可能粘贴整条链接或小写手输） */
export function normalizeRoomCode(raw: string | null | undefined): string {
  if (!raw) return ''
  const cleaned = raw
    .toUpperCase()
    // 允许直接粘贴整条邀请链接：从里面抠 `?room=` 或 `&room=`
    .replace(/^.*[?&]ROOM=([A-Z0-9]+).*$/, '$1')
    .replace(/[^A-Z0-9]/g, '')
  return cleaned.slice(0, 6)
}

/** 指纹：40 位十六进制；不合法就当没带（宁可不匹配，也不要拿半截字符串去比） */
export function normalizeSha1(raw: string | null | undefined): string {
  if (!raw) return ''
  const cleaned = raw.trim().toLowerCase()
  return /^[0-9a-f]{40}$/.test(cleaned) ? cleaned : ''
}

export function readUrlParams(search: string | undefined | null): UrlParams {
  const params = new URLSearchParams(search ?? '')
  return {
    room: normalizeRoomCode(params.get('room')),
    romSha1: normalizeSha1(params.get('rom')),
    romName: (params.get('name') ?? '').trim(),
    game: (params.get('game') ?? '').trim(),
    spectate: params.get('spectate') === '1',
  }
}
