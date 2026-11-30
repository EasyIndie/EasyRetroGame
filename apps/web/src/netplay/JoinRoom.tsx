import { useRef, useState } from 'react'
import type { StoredRomMeta } from '@erg/rom'
import { LoadingTestRom } from '../dev/LoadingTestRom.tsx'
import { useDevMode } from '../dev/useDevMode.ts'
import { ThemeToggle } from '../ui/ThemeToggle.tsx'
import { IconFilePlus } from '../ui/icons.tsx'

export interface JoinRoomProps {
  roomCode: string
  /** 邀请方 ROM 的 SHA-1（邀请链接里带过来的） */
  expectedSha1: string
  /** 邀请方 ROM 的文件名（仅用于显示，帮助受邀方找到同一个文件） */
  expectedName: string
  /** 本机 ROM 库里与邀请匹配的那一份（命中则自动进入，无需操作） */
  autoJoining: boolean
  /** 本机 ROM 库（让受邀方直接点选，而不是重新找文件） */
  library: StoredRomMeta[]
  busy: boolean
  error: string | null
  onPick(file: File): void
  onPickStored(meta: StoredRomMeta): void
  /**
   * 本机没有这份 ROM：进入大厅等房主直传。
   *
   * 注意这与"下载 ROM"不同：传输只发生在两台设备之间（WebRTC），
   * 服务器不参与，接收方只放在内存里（ADR 0003 第五次决议）。
   */
  onRequestFromHost(): void

  onBack(): void
}

/**
 * 受邀方的专用欢迎页。
 *
 * 为什么单独做一屏：受邀方唯一的任务是"交出你自己那份 ROM"，
 * 但原来的落地页有两栏、游戏库、测试 ROM、营销文案 —— 信息量远超任务本身，
 * 实际反馈是"不知道该点什么"。
 *
 * ⚠️ 这里**不会**从对方那里下载 ROM（ADR 0003）：游戏本体只在受邀方自己的设备上，
 * 我们只负责把它和房间对上号。
 */
export function JoinRoom(props: JoinRoomProps) {
  const dev = useDevMode()
  const [dragging, setDragging] = useState(false)
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  const takeFiles = (files: FileList | undefined | null): void => {
    const file = files?.[0]
    if (file) props.onPick(file)
  }

  return (
    <main className="landing join-screen" data-testid="join-screen">
      <section className="card join-card">
        <div className="join-top">
          <p className="join-banner" data-testid="join-banner">
            有人邀请你一起玩 · 房间 <strong>{props.roomCode}</strong>
          </p>
          <ThemeToggle />
        </div>

        <h1>
          加入这局，<em>先选你的 ROM</em>。
        </h1>

        <div className="join-need">
          <div className="join-need-row">
            <span>需要的游戏</span>
            <strong data-testid="join-rom-name">{props.expectedName || '未知（对方未提供文件名）'}</strong>
          </div>
          <div className="join-need-row">
            <span>ROM 指纹</span>
            <strong className="mono">
              {props.expectedSha1 ? `${props.expectedSha1.slice(0, 12)}…` : '对方未提供'}
            </strong>
          </div>
        </div>

        {props.autoJoining ? (
          <p className="hint" data-testid="join-auto">
            本机已有这份 ROM，正在进入大厅…
          </p>
        ) : (
          <>
            {/* 最短路径放最前：本机没有这份文件时，让房主直接发过来 */}
            <section className="choice-block" data-testid="join-handoff">
              <h3>让房主发给我（推荐）</h3>
              <p className="note">
                两台设备直接传（P2P），不经过我们的服务器；文件只在内存里，退出即丢。 中继模式下不可用 ——
                那时请自己准备文件。
              </p>
              <button
                type="button"
                className="btn-go"
                onClick={props.onRequestFromHost}
                disabled={props.busy}
                data-testid="join-request-rom"
              >
                进入大厅，等房主发送
              </button>
            </section>

            <section
              className={`dropzone${dragging ? ' is-dragging' : ''}`}
              data-testid="rom-dropzone"
              aria-label="ROM 拖拽区"
              onDragOver={(event) => {
                event.preventDefault()
                setDragging(true)
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(event) => {
                event.preventDefault()
                setDragging(false)
                takeFiles(event.dataTransfer.files)
              }}
              onPaste={(event) => {
                // 支持"复制文件 → 在这里 Cmd+V"，比拖拽少一步（尤其是手机上）
                const files = (event.nativeEvent as ClipboardEvent).clipboardData?.files
                if (files && files.length > 0) {
                  event.preventDefault()
                  takeFiles(files)
                }
              }}
              role="button"
              tabIndex={0}
              /* 整块可点：点图标或文字都能打开选择框，避免"点了图标没反应" */
              onClick={(event) => {
                if ((event.target as HTMLElement).closest('input, label')) return
                fileInputRef.current?.click()
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault()
                  fileInputRef.current?.click()
                }
              }}
            >
              <IconFilePlus className="dropzone-icon" size={26} />
              <strong>把你的 .nes 文件拖到这里，或点击选择文件</strong>
              <span className="dropzone-note">复制文件后按 ⌘/Ctrl + V 也可以 · 文件不会离开这台设备</span>
              <div className="dropzone-actions">
                <label className="pick">
                  <span>选择文件</span>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".nes"
                    data-testid="rom-input"
                    onChange={(event) => takeFiles(event.target.files)}
                  />
                </label>
                {dev && <LoadingTestRom disabled={props.busy} onLoad={(file) => props.onPick(file)} />}
              </div>
            </section>

            <p className="note">
              也可以自己提供文件：必须是和对方<strong>一模一样</strong>的那份（指纹相同才算）。
              如果文件在另一台设备上，用隔空投送 / 文件传输 / U 盘传过来即可。
            </p>
          </>
        )}

        {props.busy && <p className="hint">处理中…</p>}

        {props.error && (
          <p className="alert" role="alert" data-testid="rom-error">
            {props.error}
          </p>
        )}

        {props.library.length > 0 && !props.autoJoining && (
          <div className="library-list join-library" data-testid="join-library">
            <h2>
              本机 ROM <span className="count">{props.library.length}</span>
            </h2>
            {[...props.library]
              .sort((left, right) =>
                left.sha1 === props.expectedSha1 ? -1 : right.sha1 === props.expectedSha1 ? 1 : 0,
              )
              .map((meta) => (
                <div
                  className={`library-item${meta.sha1 === props.expectedSha1 ? ' needed' : ''}`}
                  key={meta.sha1}
                >
                  <button
                    type="button"
                    className="library-play"
                    onClick={() => props.onPickStored(meta)}
                    data-testid="join-library-item"
                  >
                    {meta.name}
                    {meta.sha1 === props.expectedSha1 && <span className="needed-badge">邀请所需</span>}
                    <span className="library-meta">
                      mapper {meta.header.mapper} · {meta.sha1.slice(0, 8)}
                    </span>
                  </button>
                </div>
              ))}
          </div>
        )}

        <div className="card-actions">
          <button type="button" className="ghost" onClick={props.onBack} data-testid="join-back">
            不加入了
          </button>
        </div>
      </section>
    </main>
  )
}
