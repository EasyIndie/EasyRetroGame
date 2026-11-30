/**
 * 电池存档（SRAM）的自动保存/自动恢复。
 *
 * 规则（为什么这么设计）：
 *  1. **只在单人模式生效**。联机时两侧必须从同一份初始状态起跑（锁步 + 状态摘要比对），
 *     一方恢复了本地存档、另一方没有 → 第一帧摘要就不同 → 立刻判定"不同步"。
 *     所以联机既不读也不写存档（见 NetplayView：根本不创建 keeper）。
 *  2. **写回是"发现变了才写"**：8KB 每秒比一次比每秒写一次 IndexedDB 便宜得多，
 *     也避免把闪存/配额浪费在没变化的存档上。
 *  3. **暂停/退出/页面隐藏时强制落盘**：浏览器随时可能直接杀页面，
 *     只靠定时器会丢最后几秒的进度。
 *  4. 恢复失败（长度不符/存档损坏）**不能拦住游戏启动**：宁可从头开始，也不要白屏。
 */
import type { Emulator } from '@erg/emulator-core'
import { createSaveStore, type SaveStore } from '@erg/rom'

/** 存档轮询间隔：进度变化最多晚 5 秒落盘，配合"暂停/退出强制落盘"足够 */
export const SRAM_SAVE_INTERVAL_MS = 5_000

export interface SramKeeperOptions {
  emulator: Emulator
  /** 归属的 ROM 指纹 */
  romSha1: string
  store?: SaveStore
  intervalMs?: number
  onSaved?(bytes: number): void
  onError?(message: string): void
}

export interface SramKeeper {
  /** 卡带的电池存档容量（0 = 这份 ROM 没有电池存档，keeper 会自动变成空操作） */
  readonly size: number
  /** 恢复本地存档；返回是否真的恢复了一份 */
  restore(): Promise<boolean>
  /** 有变化才写；force=true 时无条件写（退出/暂停用） */
  flush(force?: boolean): Promise<void>
  /** 丢弃内存里的存档（用户选"重新开始"时用） */
  wipe(): Promise<void>
  dispose(): void
}

/** 逐字节比较（避免为"有没有变化"分配一整块副本） */
function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false
  for (let index = 0; index < left.byteLength; index += 1) {
    if (left[index] !== right[index]) return false
  }
  return true
}

export function createSramKeeper(options: SramKeeperOptions): SramKeeper {
  const { emulator, romSha1 } = options
  const size = emulator.sramSize
  const store = size > 0 ? (options.store ?? createSaveStore()) : undefined
  const intervalMs = options.intervalMs ?? SRAM_SAVE_INTERVAL_MS

  /** 上次落盘的内容（用来判断"是否真的变了"）。undefined = 还没落过盘 */
  let lastSaved: Uint8Array | undefined
  let disposed = false
  /** 串行化写入：并发写同一份存档会让 IndexedDB 事务互相覆盖 */
  let queue: Promise<void> = Promise.resolve()

  const save = async (force: boolean): Promise<void> => {
    if (!store || size <= 0) return
    const current = emulator.readSram()
    if (current.byteLength !== size) return
    if (!force && lastSaved && sameBytes(lastSaved, current)) return
    queue = queue.then(async () => {
      if (disposed && !force) return
      try {
        await store.write(romSha1, current)
        lastSaved = current
        options.onSaved?.(current.byteLength)
      } catch (cause) {
        options.onError?.(cause instanceof Error ? cause.message : String(cause))
      }
    })
    await queue
  }

  const timer =
    size > 0
      ? setInterval(() => {
          void save(false)
        }, intervalMs)
      : undefined

  return {
    size,
    async restore() {
      if (!store || size <= 0) return false
      try {
        const record = await store.read(romSha1)
        if (!record) return false
        if (record.data.byteLength !== size) {
          // 存档来自另一份内核/另一版游戏：写进去只会让游戏读到垃圾
          options.onError?.('存档长度与当前卡带不一致，已忽略（从头开始）')
          return false
        }
        emulator.writeSram(record.data)
        lastSaved = emulator.readSram()
        return true
      } catch (cause) {
        options.onError?.(cause instanceof Error ? cause.message : String(cause))
        return false
      }
    },
    flush(force = false) {
      return save(force)
    },
    async wipe() {
      if (!store || size <= 0) return
      lastSaved = undefined
      await store.remove(romSha1)
    },
    dispose() {
      // 注意：不清空 lastSaved、不取消已经排队的写入 ——
      // 调用方通常先 `flush(true)` 再 `dispose()`，这里打断会把最后一次进度丢掉。
      disposed = true
      if (timer) clearInterval(timer)
    },
  }
}
