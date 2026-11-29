/**
 * 开发者模式（运行时开关，跟 Chrome 的"开发者模式"同一个思路）。
 *
 * 以前用构建期常量（`import.meta.env.DEV`）区分开发版/正式版，问题有三个：
 *   1. 同一份产物没法验证"正式行为"，只能重新 build 一次；
 *   2. 想给人看一眼指标/内核信息，只能让对方跑 dev server（可能不是同一份代码）；
 *   3. 线上出问题时，"打开开发者模式看一眼"这条路根本不存在 —— 而它恰恰是最省事的排查手段。
 *
 * 现在统一成**运行时开关**：
 *   - 默认关闭，正式线上就是这样，普通玩家看不到 FPS / desync / 内核标识；
 *   - 打开方式：首页底部「开发者模式」开关、设置面板里的同一个开关，
 *     或者 URL 加 `?dev=1`（`?dev=0` 关掉）——方便远程指导别人打开；
 *   - 状态存 localStorage，刷新与跨标签页都保持（订阅 storage 事件）。
 *
 * 为什么不用构建期常量兜底：一旦保留两条路径，就又会有人"只在 dev 里测过"。
 * 现在 dev 与正式**是同一份代码、同一个判断**，区别只有这个开关。
 */

const STORAGE_KEY = 'erg.devmode'
const URL_PARAM = 'dev'

const listeners = new Set<() => void>()

function notify(): void {
  for (const listener of listeners) listener()
}

/** URL 上的 ?dev=1 / ?dev=0 优先于存储（一次点击即可切换，便于远程指导） */
function readFromUrl(): boolean | null {
  try {
    const params = new URLSearchParams(globalThis.location?.search ?? '')
    const raw = params.get(URL_PARAM)
    if (raw === '1' || raw === 'true') return true
    if (raw === '0' || raw === 'false') return false
  } catch {
    // 没有 location（测试环境）：忽略
  }
  return null
}

function readFromStorage(): boolean | null {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY)
    if (raw === '1') return true
    if (raw === '0') return false
  } catch {
    // 隐私模式：按关闭处理
  }
  return null
}

let enabled = readFromUrl() ?? readFromStorage() ?? false

// URL 参数生效后要落盘，否则刷新一次就丢了
{
  const fromUrl = readFromUrl()
  if (fromUrl !== null) {
    try {
      globalThis.localStorage?.setItem(STORAGE_KEY, fromUrl ? '1' : '0')
    } catch {
      // 存不了就只在本页生效
    }
  }
}

/** 非 React 代码（如内核选择）用的同步读取 */
export function isDevMode(): boolean {
  return enabled
}

export function setDevMode(next: boolean): void {
  enabled = next
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, next ? '1' : '0')
  } catch {
    // 存不了就只在本页生效
  }
  // 页面上的"开发者模式"标记（也给 CSS 用）
  const root = globalThis.document?.documentElement
  if (root) {
    if (next) root.dataset['dev'] = '1'
    else delete root.dataset['dev']
  }
  notify()
}

export function toggleDevMode(): void {
  setDevMode(!enabled)
}

export function subscribeDevMode(listener: () => void): () => void {
  listeners.add(listener)
  const onStorage = (event: StorageEvent) => {
    if (event.key !== STORAGE_KEY) return
    enabled = event.newValue === '1'
    notify()
  }
  globalThis.addEventListener?.('storage', onStorage)
  return () => {
    listeners.delete(listener)
    globalThis.removeEventListener?.('storage', onStorage)
  }
}
