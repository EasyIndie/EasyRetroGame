import { STORAGE_KEYS } from '../ui/storage-keys.ts'

/**
 * 大厅昵称：`玩家-<ROM 指纹前 4 位><本机随机后缀>`。
 *
 * 为什么带后缀：同一个 ROM 的两个人，指纹相同 → 昵称会一模一样，大厅里分不清谁是谁。
 * 后缀存本机（一次随机、长期复用），这样对方看到的名字是稳定的。
 */
export function displayName(
  sha1: string,
  storage: Pick<Storage, 'getItem' | 'setItem'> | undefined = globalThis.localStorage,
): string {
  // 隐私模式下 `getItem` 也可能直接抛（不只是返回 null），两边都要接住
  let tag = ''
  try {
    tag = storage?.getItem(STORAGE_KEYS.playerTag) ?? ''
  } catch {
    tag = ''
  }
  if (!tag) {
    tag = String(Math.floor(1000 + Math.random() * 9000))
    try {
      storage?.setItem(STORAGE_KEYS.playerTag, tag)
    } catch {
      // 存不了就只在本次会话内生效：名字仍可读、只是刷新后可能变
    }
  }
  return `玩家-${sha1.slice(0, 4)}${tag.slice(-2)}`
}
