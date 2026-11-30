import { useState } from 'react'
import { isValidRoomCode } from '@erg/protocol'
import { PEER_GRACE_MS, isLocalOnlyUrl } from './lobby-state.ts'
import { QrCode } from '../ui/QrCode.tsx'
import type { LobbyState } from './useLobby.ts'
import { DevBadge } from '../ui/DevBadge.tsx'

export interface LobbyProps {
  /** 本次要联机的 ROM 名称（让用户确认"我邀请的是哪个游戏"） */
  romName?: string
  lobby: LobbyState & {
    createRoom(): void
    joinRoom(code: string): void
    setReady(ready: boolean): void
    leave(): void
  }
  onBack(): void
}

/** 房间大厅：房间码、邀请链接、玩家列表、就绪与开局。 */
export function Lobby({ lobby, onBack, romName }: LobbyProps) {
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

  /**
   * 昵称去重：同一浏览器/同一份 ROM 的两个标签页会拿到相同的昵称（tag 存在 localStorage 里），
   * 大厅里就变成"玩家-3679 / 玩家-3679"分不清谁是谁。
   * 这里对重名的玩家追加 #1/#2（不改变玩家自己看到的昵称来源，只影响展示）。
   */
  const labelByPeer = new Map<string, string>()
  {
    const total = new Map<string, number>()
    for (const peer of lobby.peers) {
      total.set(peer.displayName, (total.get(peer.displayName) ?? 0) + 1)
    }
    const seen = new Map<string, number>()
    for (const peer of lobby.peers) {
      const duplicated = (total.get(peer.displayName) ?? 0) > 1
      const order = (seen.get(peer.displayName) ?? 0) + 1
      seen.set(peer.displayName, order)
      labelByPeer.set(peer.peerId, duplicated ? `${peer.displayName} #${order}` : peer.displayName)
    }
  }
  const displayNameOf = (peerId: string, name: string): string => labelByPeer.get(peerId) ?? name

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

  /**
   * 房间码输入归一化。
   *
   * 两个真实痛点：
   *   1. 房间码不含 0/O/1/I（故意去掉易混字符），用户照着念很容易输错；
   *   2. 很多人直接把整条邀请链接粘进来。
   * 所以：能从链接里抠出 `?room=` 就抠，否则只保留合法字符并转大写。
   */
  const normalizeCode = (raw: string): string => {
    const fromLink = /[?&]room=([A-Za-z0-9]{1,12})/.exec(raw)
    const source = fromLink?.[1] ?? raw
    return source
      .toUpperCase()
      .replace(/[^A-HJ-NP-Z2-9]/g, '')
      .slice(0, 6)
  }

  const codeValid = isValidRoomCode(codeInput)

  if (lobby.phase === 'idle') {
    return (
      <div className="sheetpage">
        <div className="card lobby lobby-choice">
          <div className="lobby-head">
            <h2>联机</h2>
            <DevBadge />
          </div>
          {romName && <p className="lobby-rom">游戏：{romName}</p>}

          {/* 两件事必须分开放：之前"创建房间"和"输入码 + 加入"在同一行，
              新用户会以为要先输一个码再点"创建房间"。 */}
          <section className="choice-block" data-testid="choice-create">
            <h3>我是房主</h3>
            <p className="note">生成一个房间，把邀请链接发给朋友，等他进来。</p>
            <button type="button" className="btn-play" onClick={lobby.createRoom} data-testid="lobby-create">
              创建房间
            </button>
          </section>

          <div className="choice-divider" aria-hidden="true">
            <span>或者</span>
          </div>

          <section className="choice-block" data-testid="choice-join">
            <h3>加入朋友的房间</h3>
            <p className="note">输入对方给你的 6 位房间码，也可以直接粘贴邀请链接。</p>
            <form
              className="lobby-join"
              onSubmit={(event) => {
                event.preventDefault()
                if (codeValid) lobby.joinRoom(codeInput)
              }}
            >
              <input
                value={codeInput}
                onChange={(event) => setCodeInput(normalizeCode(event.target.value))}
                onPaste={(event) => {
                  // 直接粘贴邀请链接：整段交给 normalizeCode 提取 ?room=
                  const text = event.clipboardData.getData('text')
                  if (text) {
                    event.preventDefault()
                    setCodeInput(normalizeCode(text))
                  }
                }}
                placeholder="6 位房间码"
                aria-label="房间码"
                inputMode="text"
                autoCapitalize="characters"
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                // 不要设 maxLength：粘贴整条邀请链接时浏览器会先截断成 6 个字符，
                // 结果只剩 "https:"（归一化后变成 "HTTPS"）。长度由 normalizeCode 截断。
                data-testid="lobby-code-input"
              />
              <button type="submit" className="btn-ghost" disabled={!codeValid} data-testid="lobby-join">
                加入
              </button>
            </form>
            <p className="note choice-hint">房间码不含 0 · O · 1 · I（避免念错），共 6 位字母数字。</p>
          </section>

          <p className="note">双方必须使用同一份 ROM（只比对指纹，不传输内容）。</p>
          <div className="card-actions">
            <button type="button" className="btn-quiet" onClick={onBack}>
              返回
            </button>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="sheetpage" data-testid="lobby">
      <div className="card lobby">
        <div className="lobby-head">
          <h2>
            房间 <span className="count">{lobby.roomCode}</span>
          </h2>
          <DevBadge />
        </div>

        <div className="lobby-invite">
          <input readOnly value={lobby.inviteUrl} aria-label="邀请链接" data-testid="lobby-invite" />
          <button
            type="button"
            className="btn-play"
            onClick={() => void copyInvite()}
            data-testid="lobby-copy"
          >
            {copied ? '已复制' : '复制邀请链接'}
          </button>
        </div>

        {/*
          二维码只在"看得到、扫得着"的设备上显示：手机自己扫自己的屏幕没有意义，
          所以窄屏/触屏设备只留复制按钮（.lobby-qr 由 CSS 在宽屏显示）。
        */}
        <div className="lobby-qr">
          <QrCode value={lobby.inviteUrl} label="邀请链接二维码（手机扫码加入）" size={150} />
          <div className="lobby-qr-copy">
            <strong>用手机扫这里</strong>
            {isLocalOnlyUrl(lobby.inviteUrl) ? (
              <span className="warn" data-testid="lobby-qr-local">
                你现在用的是本机地址（localhost），手机扫了打不开。用局域网地址打开本页 （例如{' '}
                <code>https://192.168.x.x:4173</code>）再生成二维码。
              </span>
            ) : (
              <span className="note">扫码后选自己的 ROM，双方指纹一致就能开局。</span>
            )}
          </div>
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
                  {displayNameOf(peer.peerId, peer.displayName)}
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
            <li className="empty" data-testid="lobby-peer-missing">
              <span className="peer-slot">P2</span>
              <span className="peer-name">
                {lobby.peerLostAt ? '对方断线了，正在等它回来…' : '等待对方加入…'}
              </span>
              <span className="peer-ready">{lobby.peerLostAt ? '重连中' : '未加入'}</span>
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

        {/* 掉线宽限：10 秒内对方回来就不用重开房（以前是一次抖动就把房间拆了） */}
        {lobby.peerLostAt !== null && lobby.peers.length < 2 && (
          <p className="note" data-testid="lobby-reconnect">
            对方断线了，最多等 {Math.round(PEER_GRACE_MS / 1000)} 秒；房间码仍然有效。
          </p>
        )}

        <div className="lobby-actions">
          <button
            type="button"
            className={lobby.selfReady ? 'btn-ghost ready-on' : 'btn-play'}
            disabled={lobby.peers.length < 2 || blocked}
            onClick={() => lobby.setReady(!lobby.selfReady)}
            data-testid="lobby-ready"
          >
            {lobby.selfReady ? '取消准备' : '准备开始'}
          </button>
          <button type="button" className="btn-quiet" onClick={lobby.leave} data-testid="lobby-leave">
            离开房间
          </button>
        </div>
      </div>
    </div>
  )
}
