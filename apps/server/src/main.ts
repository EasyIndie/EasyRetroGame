/**
 * 信令服务入口。
 *
 * 约束（ADR 0003）：服务端永不接触 ROM 内容、画面或按键流；
 * 只做房间、信令转发与 ICE 凭证。任何二进制帧都会被拒绝。
 *
 * 启动：pnpm --filter @erg/server dev
 * 端口：ERG_SIGNAL_PORT（默认 8787）
 */
import { createSignalingServer } from './signaling.ts'

const port = Number(process.env.ERG_SIGNAL_PORT ?? 8787)
const host = process.env.ERG_SIGNAL_HOST ?? '0.0.0.0'

const server = await createSignalingServer({
  port,
  host,
  onLog: (event, detail) => {
    console.info(`[signal] ${event}`, detail ?? '')
  },
})

console.info(`[signal] listening on ws://${host}:${server.port}`)

const shutdown = async (): Promise<void> => {
  await server.close()
  process.exit(0)
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
