export * from './lockstep.ts'

/**
 * 传输抽象：loopback（单机/测试）与 WebRTC 可互换。
 * 上层只依赖这个接口，不依赖具体网络实现。
 */
export interface Transport {
  readonly kind: string
  /** 消息体为 UTF-8 文本（协议层是 JSON） */
  send(payload: string): void
  onMessage(handler: (payload: string) => void): () => void
  close(): void
}
