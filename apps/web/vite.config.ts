import basicSsl from '@vitejs/plugin-basic-ssl'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

/**
 * 两种运行模式：
 *   pnpm dev        → http://127.0.0.1:5173（仅本机，e2e 使用）
 *   pnpm dev:lan    → https://<局域网 IP>:5173（供其它设备访问）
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
      // 信令服务：页面用同源 /signal，由代理转发到本地 8787（https 下避免混合内容）
      '/signal': {
        target: process.env.ERG_SIGNAL_TARGET ?? 'ws://127.0.0.1:8787',
        ws: true,
        changeOrigin: true,
      },
    },
  },
  /**
   * 正式版验收：`ERG_LAN=1 pnpm --filter @erg/web preview`
   *   → https://<局域网 IP>:4173
   *
   * 为什么局域网验收也必须 HTTPS：Web Crypto（ROM 指纹）与 AudioWorklet 都要求安全上下文，
   * http://192.168.x.x 下会变成"ROM 校验失败 / 没声音"，看到的就不是真实线上表现。
   * 同时把 /signal 转发到信令服务，联机才能在大厅里真正连上。
   */
  preview: {
    host: lanMode ? '0.0.0.0' : '127.0.0.1',
    port: 4173,
    strictPort: true,
    ...(lanMode
      ? {
          https: {},
          proxy: {
            '/signal': {
              target: process.env.ERG_SIGNAL_TARGET ?? 'ws://127.0.0.1:8787',
              ws: true,
              changeOrigin: true,
            },
          },
        }
      : {}),
  },
  // 不内联资源：AudioWorklet 必须通过真实 URL 加载（data: URL 在部分浏览器被拒）
  build: { target: 'es2022', assetsInlineLimit: 0 },
})
