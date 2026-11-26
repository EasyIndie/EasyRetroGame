import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react()],
  server: { host: '127.0.0.1', port: 5173, strictPort: true },
  // 不内联资源：AudioWorklet 必须通过真实 URL 加载（data: URL 在部分浏览器被拒）
  build: { target: 'es2022', assetsInlineLimit: 0 },
})
