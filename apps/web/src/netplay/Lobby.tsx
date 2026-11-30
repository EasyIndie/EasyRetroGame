import { useState } from 'react'
import { isValidRoomCode, type RoomTarget } from '@erg/protocol'
import type { StoredRomMeta } from '@erg/rom'
import { PEER_GRACE_MS, isLocalOnlyUrl, spectateLink } from './lobby-state.ts'
import { QrCode } from '../ui/QrCode.tsx'
import type { LobbyState } from './useLobby.ts'
import { DevBadge } from '../ui/DevBadge.tsx'

/** ROM 直传的 UI 状态（护栏都在这里体现：显式同意、进度、失败原因） */
export type HandoffState =
  | { phase: 'idle' }
  | { phase: 'connecting' }
  | { phase: 'waiting' }
  | { phase: 'sending'; done: number; total: number }
  | { phase: 'receiving'; done: number; total: number }
  | { phase: 'done' }
  | { phase: 'error'; message: string }

export interface LobbyProps {
  /** 本次要联机的 ROM 名称（让用户确认"我邀请的是哪个游戏"） */
  romName?: string
  /** 本机当前运行的 ROM 指纹（用来判断"和房间要的还是不是同一份"） */
  romSha1?: string
  lobby: LobbyState & {
    createRoom(): void
    joinRoom(code: string): void
    setReady(ready: boolean): void
    leave(): void
    pickGame(target: RoomTarget): void
  }
  /** 本机 ROM 库（"换游戏"里可以直接选自己有的） */
  library?: StoredRomMeta[]
  /** 房主换游戏 / 受邀方换成本地已有的一份：由上层负责真的把 ROM 换上 */
  onPickTarget?(target: RoomTarget): void
  /** 本机没有房主要求的 ROM：让用户选文件 */
  onPickFile?(file: File): void
  /** ROM 直传状态与发起入口（sender = 房主发，receiver = 受邀方收） */
  handoff?: HandoffState
  onStartHandoff?(role: 'sender' | 'receiver'): void
  onBack(): void
}

/** 房间大厅：房间码、邀请链接、玩家列表、就绪与开局。 */
export function Lobby({
  lobby,
  onBack,
  romName,
  romSha1,
  library = [],
  onPickTarget,
  onPickFile,
  handoff = { phase: 'idle' },
  onStartHandoff,
}: LobbyProps) {
  const [copied, setCopied] = useState(false)
  /** 发送 ROM 的显式同意（默认关闭、不做诱导 —— G3） */
  const [romConsent, setRomConsent] = useState(false)
  const [codeInput, setCodeInput] = useState('')
  const [pickerOpen, setPickerOpen] = useState(false)

  /**
   * 房间目标游戏 vs 本机 ROM。
   *
   * 换游戏之后，两边的 ROM 必须**完全一致**才能开局（锁步的前提）。
   * 所以大厅要把"你现在跑的是不是房间要的那份"直接说清楚，
   * 而不是等点了准备才弹出"ROM 不一致"。
   */
  const target = lobby.target
  // 本机还没有 ROM（等直传）也算"不一致"：这样才会显示"发送 / 接收"入口
  const localMatches = !target ? true : Boolean(romSha1 && target.romSha1 === romSha1)
  /**
   * 玩家位和观众位分开算：观众不该让"还差一个人"的判断失效
   * （以前 peerCount<2 会把一个观众也算成"人已到齐"）。
   */
  const playerPeers = lobby.peers.filter((item) => (lobby.roles[item.peerId] ?? 'player') === 'player')
  const spectatorPeers = lobby.peers.filter((item) => lobby.roles[item.peerId] === 'spectator')
  const targetName = target?.romName ?? romName ?? '（未知）'
  /**
   * 需不需要 ROM 直传：
   *   - 受邀方：本机没有这份（`!localMatches`）；
   *   - 房主：自己当然有，但**对端没有**（对端的 ROM 指纹为空）—— 房主也要能主动发。
   */
  const otherLacksRom = playerPeers.some((peer) => peer.peerId !== lobby.peerId && !peer.romSha1)
  const handoffNeeded = !localMatches || otherLacksRom

  const chooseTarget = (next: RoomTarget): void => {
    setPickerOpen(false)
    // 房主换游戏：先改房间（服务端会把所有人置为未准备），再换本机 ROM
    lobby.pickGame(next)
    // 受邀方点"换成我有的这份"：只改本机，随后 useLobby 会自动上报新身份
    onPickTarget?.(next)
  }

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
  const peerCount = playerPeers.length
  const spectateUrl = spectateLink(
    lobby.roomCode,
    target?.romSha1 ?? romSha1 ?? '',
    target?.romName ?? romName,
  )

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
    if (lobby.isSpectator) {
      return peerCount < 2
        ? { text: '你在观战：等两位玩家进来并都准备好，就会自动开始。', tone: 'note' }
        : { text: '你在观战：两位玩家都点「准备开始」后自动开始。', tone: 'note' }
    }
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

        <section className="lobby-game" data-testid="lobby-game">
          <div className="lobby-game-main">
            <span className="note">本局游戏</span>
            <strong data-testid="lobby-game-name">{targetName}</strong>
            {target && (
              <em className={localMatches ? 'rom-tag mine' : 'rom-tag go'} data-testid="lobby-game-match">
                {localMatches ? '与你本机一致' : '需要换成同一份 ROM'}
              </em>
            )}
          </div>
          {lobby.isHost && !lobby.start && (
            <button
              type="button"
              className="btn-quiet"
              onClick={() => setPickerOpen((open) => !open)}
              data-testid="lobby-change-game"
              aria-expanded={pickerOpen}
            >
              {pickerOpen ? '取消' : '换游戏'}
            </button>
          )}
        </section>

        {pickerOpen && (
          <div className="lobby-picker" data-testid="lobby-picker">
            <p className="note">
              换完双方都要重新点「准备开始」。对方没有这份文件时，可以直接把 ROM 发过去。
            </p>
            {library.length === 0 && <p className="note">你的 ROM 库还是空的，先回首页拖入一个 .nes。</p>}
            {library.map((meta) => (
              <button
                key={meta.sha1}
                type="button"
                className="picker-row"
                onClick={() => chooseTarget({ romSha1: meta.sha1, romName: meta.name })}
                data-testid={`picker-rom-${meta.sha1.slice(0, 8)}`}
              >
                <strong>{meta.name}</strong>
                <em className="rom-tag mine">我的</em>
              </button>
            ))}
          </div>
        )}

        {!localMatches && (
          <div className="lobby-mismatch" data-testid="lobby-mismatch">
            <p className="warn">
              {romSha1
                ? `房间要的是《${targetName}》，你本机正在跑的不是这一份。换成同一份 ROM 才能开局。`
                : `这局要玩《${targetName}》，你本机还没有这份 ROM。让房主发给你，或者自己选文件。`}
            </p>
            {onPickFile && (
              <label className="btn-ghost btn-file">
                选择 ROM 文件
                <input
                  type="file"
                  accept=".nes,application/octet-stream"
                  data-testid="lobby-rom-input"
                  onChange={(event) => {
                    const file = event.target.files?.[0]
                    if (file) onPickFile(file)
                  }}
                />
              </label>
            )}
          </div>
        )}

        {/*
          ROM 直传（ADR 0003 第五次决议）：
          房主必须**显式勾选**"我有权分享"才会出现发送按钮；受邀方自己点"接收"。
          只走 P2P —— 中继会让服务器碰到 ROM 字节，所以失败就明说。
        */}
        {(handoffNeeded || handoff.phase !== 'idle') && onStartHandoff && (
          <section className="lobby-mismatch" data-testid="lobby-handoff">
            <p className="note">
              {lobby.isHost
                ? '对方本机还没有这份 ROM。可以直接把文件发过去（两台设备直传，不经服务器）。'
                : '本机没有这份 ROM：让房主发过来，或者自己选文件。'}
            </p>
            {/*
              ROM 直传（ADR 0003 第五次决议）：
              房主要**显式勾选**"我有权分享"才会出现发送按钮；受邀方自己点"接收"。
              只走 P2P —— 中继会让服务器碰到 ROM 字节，所以失败就明说。
            */}
            {handoff.phase === 'idle' && onStartHandoff && (
              <div className="handoff" data-testid="handoff-idle">
                {lobby.isHost ? (
                  <>
                    <label className="handoff-consent">
                      <input
                        type="checkbox"
                        checked={romConsent}
                        onChange={(event) => setRomConsent(event.target.checked)}
                        data-testid="handoff-consent"
                      />
                      我有权把这份 ROM 分享给对方（两台设备直传，不经服务器）
                    </label>
                    <button
                      type="button"
                      className="btn-play"
                      disabled={!romConsent}
                      onClick={() => onStartHandoff('sender')}
                      data-testid="handoff-send"
                    >
                      把 ROM 发给对方
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="btn-play"
                    onClick={() => onStartHandoff('receiver')}
                    data-testid="handoff-receive"
                  >
                    接收房主发来的 ROM
                  </button>
                )}
              </div>
            )}

            {handoff.phase === 'connecting' && (
              <p className="note" data-testid="handoff-status">
                正在建立直连（不经服务器）…
              </p>
            )}
            {handoff.phase === 'waiting' && (
              <p className="note" data-testid="handoff-status">
                已发出请求，等对方接受…
              </p>
            )}
            {(handoff.phase === 'sending' || handoff.phase === 'receiving') && (
              <p className="note" data-testid="handoff-status">
                {handoff.phase === 'sending' ? '正在发送' : '正在接收'} {handoff.done}/{handoff.total} 块
              </p>
            )}
            {handoff.phase === 'done' && (
              <p className="hint" data-testid="handoff-done">
                ROM 已就位（只存在内存里，退出即丢）。双方准备好就能开局。
              </p>
            )}
            {handoff.phase === 'error' && (
              <p className="warn" data-testid="handoff-error">
                {handoff.message}
              </p>
            )}
          </section>
        )}

        <ul className="lobby-peers">
          {/* 只列玩家：观众单独一段，否则同一个人会在两个列表里各出现一次 */}
          {playerPeers.map((peer) => {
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
          {playerPeers.length < 2 && (
            <li className="empty" data-testid="lobby-peer-missing">
              <span className="peer-slot">P2</span>
              <span className="peer-name">
                {lobby.peerLostAt ? '对方断线了，正在等它回来…' : '等待对方加入…'}
              </span>
              <span className="peer-ready">{lobby.peerLostAt ? '重连中' : '未加入'}</span>
            </li>
          )}
        </ul>

        {spectatorPeers.length > 0 && (
          <ul className="lobby-peers lobby-spectators" data-testid="lobby-spectators">
            {spectatorPeers.map((peer) => (
              <li key={peer.peerId}>
                <span className="peer-slot">观</span>
                <span className="peer-name">
                  {displayNameOf(peer.peerId, peer.displayName)}
                  {peer.peerId === lobby.peerId ? '（你）' : ''}
                </span>
                <span className="peer-ready">观众</span>
              </li>
            ))}
          </ul>
        )}

        {lobby.isHost && !lobby.isSpectator && (
          <div className="lobby-spectate-invite">
            <span className="note">想让别人只看不打？把这个观战链接发给他（不占玩家位）。</span>
            <button
              type="button"
              className="btn-quiet"
              data-testid="lobby-copy-spectate"
              onClick={() => void navigator.clipboard.writeText(spectateUrl).catch(() => undefined)}
            >
              复制观战链接
            </button>
          </div>
        )}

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
          {!lobby.isSpectator && (
            <button
              type="button"
              className={lobby.selfReady ? 'btn-ghost ready-on' : 'btn-play'}
              disabled={playerPeers.length < 2 || blocked}
              onClick={() => lobby.setReady(!lobby.selfReady)}
              data-testid="lobby-ready"
            >
              {lobby.selfReady ? '取消准备' : '准备开始'}
            </button>
          )}
          <button type="button" className="btn-quiet" onClick={lobby.leave} data-testid="lobby-leave">
            {lobby.isSpectator ? '退出观战' : '离开房间'}
          </button>
        </div>
      </div>
    </div>
  )
}
