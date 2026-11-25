import { MVP_GAME } from '@erg/gamedb'
import { PROTOCOL_VERSION } from '@erg/protocol'
import { SUPPORTED_MAPPERS } from '@erg/rom'
import { TARGET_FPS } from '@erg/av'

export function App() {
  return (
    <main>
      <h1>EasyRetroGame</h1>
      <p className="tagline">
        拖入你自己的 ROM，发一条链接，30 秒和朋友开一局。
        <br />
        游戏文件只在你的浏览器里解析，永不上传。
      </p>

      <section className="dropzone" data-testid="rom-dropzone" aria-label="ROM 拖拽区">
        <strong>把 .nes 文件拖到这里</strong>
        <span>第 6 步接入本地解析（当前为骨架版本）</span>
      </section>

      <div className="meta" data-testid="build-meta">
        <div>
          MVP 目标游戏：<code>{MVP_GAME.title}</code> · {MVP_GAME.maxPlayers} 人 · core{' '}
          <code>{MVP_GAME.preferredCore}</code>
        </div>
        <div>
          帧率基线：<code>{TARGET_FPS.toFixed(4)}</code> Hz · 协议版本 <code>v{PROTOCOL_VERSION}</code> ·
          mapper 白名单 <code>{SUPPORTED_MAPPERS.join('/')}</code>
        </div>
      </div>
    </main>
  )
}
