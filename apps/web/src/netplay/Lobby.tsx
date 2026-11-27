import { useState } from 'react'
import type { LobbyState } from './useLobby.ts'

export interface LobbyProps {
  lobby: LobbyState & {
    createRoom(): void
    joinRoom(code: string): void
    setReady(ready: boolean): void
    leave(): void
  }
  onBack(): void
}

/** 房间大厅：房间码、邀请链接、玩家列表、就绪与开局。 */
export function Lobby({ lobby, onBack }: LobbyProps) {
  const [copied, setCopied] = useState(false)
  const [codeInput, setCodeInput] = useState('')

  const copyInvite = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(lobby.inviteUrl)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      setCopied(false)
    }
  }

  // 兼容性/房间错误时禁止准备（由 message 表达）
  const blocked = Boolean(lobby.message)
  const peerCount = lobby.peers.length

  const hint: { text: string; tone: string } = (() => {
    if (blocked) return { text: '先解决上面的问题，才能开始对局。', tone: 'warn' }
    if (peerCount < 2) {
      return {
        text: '对方还没进来：把邀请链接发给他（或告诉他房间码）。两人都点「准备开始」后才会开局。',
        tone: 'note',
      }
    }
    if (lobby.selfReady && !lobby.peerReady) {
      return { text: '你已准备，正在等对方点「准备开始」…', tone: 'note' }
    }
    if (!lobby.selfReady && lobby.peerReady) {
      return { text: '对方已准备，等你点「准备开始」就会开局。', tone: 'note' }
    }
    if (lobby.selfReady && lobby.peerReady) {
      return { text: '双方已准备，正在开始…', tone: 'note' }
    }
    return { text: '两人都点「准备开始」后自动开局（不限先后顺序）。', tone: 'note' }
  })()

  if (lobby.phase === 'idle') {
    return (
      <div className="card lobby">
        <h2>联机</h2>
        <p className="note">创建房间并把链接发给朋友，或输入对方的房间码加入。</p>
        <div className="lobby-actions">
          <button type="button" className="primary" onClick={lobby.createRoom} data-testid="lobby-create">
            创建房间
          </button>
          <div className="lobby-join">
            <input
              value={codeInput}
              onChange={(event) => setCodeInput(event.target.value.toUpperCase().slice(0, 6))}
              placeholder="房间码"
              aria-label="房间码"
              data-testid="lobby-code-input"
            />
            <button
              type="button"
              disabled={codeInput.length !== 6}
              onClick={() => lobby.joinRoom(codeInput)}
              data-testid="lobby-join"
            >
              加入
            </button>
          </div>
        </div>
        <p className="note">联机要求双方使用**同一份 ROM**（会比对指纹，不传输内容）。</p>
        <div className="card-actions">
          <button type="button" className="ghost" onClick={onBack}>
            返回
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="card lobby" data-testid="lobby">
      <h2>
        房间 <span className="count">{lobby.roomCode}</span>
      </h2>

      <div className="lobby-invite">
        <input readOnly value={lobby.inviteUrl} aria-label="邀请链接" data-testid="lobby-invite" />
        <button type="button" onClick={() => void copyInvite()} data-testid="lobby-copy">
          {copied ? '已复制' : '复制邀请链接'}
        </button>
      </div>

      <ul className="lobby-peers">
        {lobby.peers.map((peer) => {
          const isSelf = peer.peerId === lobby.peerId
          const slot = lobby.slots?.[peer.peerId]
          const ready = Boolean(lobby.ready[peer.peerId])
          return (
            <li key={peer.peerId} className={isSelf ? 'self' : ''}>
              <span className="peer-slot">P{(slot ?? (isSelf ? 0 : 1)) + 1}</span>
              <span className="peer-name">
                {peer.displayName}
                {isSelf ? '（你）' : ''}
                {isSelf && lobby.isHost ? <span className="peer-host">房主</span> : null}
              </span>
              <span
                className={ready ? 'peer-ready on' : 'peer-ready'}
                data-testid={`peer-ready-${peer.peerId === lobby.peerId ? 'self' : 'peer'}`}
              >
                {ready ? '已准备' : '未准备'}
              </span>
            </li>
          )
        })}
        {lobby.peers.length < 2 && (
          <li className="empty">
            <span className="peer-slot">P2</span>
            <span className="peer-name">等待对方加入…</span>
            <span className="peer-ready">未加入</span>
          </li>
        )}
      </ul>

      {/* 下一步提示：大厅最常见的困惑是"我现在该点吗" */}
      <p className={hint.tone} data-testid="lobby-hint">
        {hint.text}
      </p>

      {lobby.message && (
        <p className="warn" data-testid="lobby-message">
          {lobby.message}
        </p>
      )}

      <div className="lobby-actions">
        <button
          type="button"
          className={lobby.selfReady ? 'ready-on' : 'primary'}
          disabled={lobby.peers.length < 2 || blocked}
          onClick={() => lobby.setReady(!lobby.selfReady)}
          data-testid="lobby-ready"
        >
          {lobby.selfReady ? '取消准备' : '准备开始'}
        </button>
        <button type="button" onClick={lobby.leave} data-testid="lobby-leave">
          离开房间
        </button>
      </div>
    </div>
  )
}
