/**
 * 仿真网络（仅测试用）：可控单向延迟、抖动、丢包、乱序。
 *
 * 用途：在没有真实浏览器/网络的 CI 里验证"确定性锁步在恶劣网络下是否会 desync 或卡死"。
 */

export interface NetworkSimOptions {
  /** 单向延迟（毫秒） */
  latencyMs: number
  /** 延迟抖动（毫秒，±） */
  jitterMs?: number
  /** 丢包率 0..1 */
  lossRate?: number
  /** 乱序率 0..1（实现方式：让该包提前到达，从而越过更早发出的包） */
  reorderRate?: number
  seed?: number
}

export interface SimEndpoint<T> {
  send(payload: T): void
  onMessage(handler: (payload: T) => void): void
}

export interface SimulatedNetwork<T> {
  readonly endpoints: [SimEndpoint<T>, SimEndpoint<T>]
  /** 推进虚拟时间并按到达顺序投递 */
  advance(ms: number): void
  readonly stats: { sent: number; delivered: number; dropped: number; reordered: number }
}

function makeRandom(seed: number): () => number {
  let state = seed >>> 0 || 1
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 0x100000000
  }
}

export function createSimulatedNetwork<T>(options: NetworkSimOptions): SimulatedNetwork<T> {
  const random = makeRandom(options.seed ?? 20260101)
  const jitter = options.jitterMs ?? 0
  const loss = options.lossRate ?? 0
  const reorder = options.reorderRate ?? 0

  let clock = 0
  let seq = 0
  const handlers: Array<((payload: T) => void) | null> = [null, null]
  const inFlight: Array<{ at: number; to: number; payload: T; seq: number }> = []
  const stats = { sent: 0, delivered: 0, dropped: 0, reordered: 0 }

  const makeEndpoint = (index: 0 | 1): SimEndpoint<T> => ({
    send(payload) {
      stats.sent += 1
      if (loss > 0 && random() < loss) {
        stats.dropped += 1
        return
      }
      let at = clock + Math.max(0, options.latencyMs + (random() * 2 - 1) * jitter)
      if (reorder > 0 && random() < reorder) {
        stats.reordered += 1
        // 提前到达 → 会排到更早发出的包之前
        at = Math.max(clock, at - Math.max(options.latencyMs * 0.6, 1))
      }
      inFlight.push({ at, to: index === 0 ? 1 : 0, payload, seq: seq++ })
    },
    onMessage(handler) {
      handlers[index] = handler
    },
  })

  return {
    endpoints: [makeEndpoint(0), makeEndpoint(1)],
    advance(ms) {
      clock += ms
      inFlight.sort((left, right) => left.at - right.at || left.seq - right.seq)
      while (inFlight.length > 0 && inFlight[0]!.at <= clock) {
        const item = inFlight.shift()!
        stats.delivered += 1
        handlers[item.to]?.(item.payload)
      }
    },
    stats,
  }
}
