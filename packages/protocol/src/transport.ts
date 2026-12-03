/**
 * 传输抽象：loopback（单机/测试）与 WebRTC 可互换。
 *
 * 放在 protocol 包而不是 netplay：传输实现（loopback/webrtc）需要引用这个接口，
 * 而 netplay 又依赖传输做测试 —— 接口放中间层才能避免 workspace 依赖成环。
 */
export interface Transport {
  readonly kind: string
  /** 可选：底层发送队列积压的字节数；ROM 分块用它做背压（没有则视为不积压） */
  readonly bufferedAmount?: number
  /** 消息体为 UTF-8 文本（协议层是 JSON） */
  send(payload: string): void
  onMessage(handler: (payload: string) => void): () => void
  close(): void
}
