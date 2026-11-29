import basicSsl from '@vitejs/plugin-basic-ssl'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

/**
 * 两种运行模式：
 *   pnpm dev        → http://127.0.0.1:5173（仅本机，e2e 使用）
 *   pnpm dev:lan    → https://<局域网 IP>:5173（开发用；正式部署见 `pnpm serve`）
 *
 * 正式部署不走 vite：`pnpm serve` 用一个小 HTTPS 服务器同时提供页面与 `/signal` 信令（单进程单端口）。
 *
 * 为什么局域网必须是 HTTPS：Web Crypto（ROM 指纹）与 AudioWorklet 都要求安全上下文，
 * http://192.168.x.x 不是安全上下文，会导致"ROM 校验失败 / 没有声音"。
 * 自签证书首次访问需在浏览器里手动信任（点击"继续访问"）。
 */
const lanMode = process.env.ERG_LAN === '1'

export default defineConfig({
  plugins: lanMode ? [react(), basicSsl()] : [react()],
  server: {
    host: lanMode ? '0.0.0.0' : '127.0.0.1',
    port: 5173,
    strictPort: true,
    ...(lanMode ? { https: {} } : {}),
    proxy: {
      // 开发时的信令服务：页面用同源 /signal，由代理转发到 `pnpm --filter @erg/server dev`（默认 8787）
      // 正式部署不需要这层代理：`pnpm serve` 里信令与页面是同一个端口
      '/signal': {
        target: process.env.ERG_SIGNAL_TARGET ?? 'ws://127.0.0.1:8787',
        ws: true,
        changeOrigin: true,
      },
    },
  },
  // 不内联资源：AudioWorklet 必须通过真实 URL 加载（data: URL 在部分浏览器被拒）
  build: { target: 'es2022', assetsInlineLimit: 0 },
})
