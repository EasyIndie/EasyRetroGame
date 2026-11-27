import { useCallback, useEffect, useMemo, useState } from 'react'
import { computeRomSha1, createRomStore, shortFingerprint, validateRom } from '@erg/rom'
import type { StoredRomMeta } from '@erg/rom'
import {
  type InputProfile,
  type KeyboardPort,
  type PlayerCount,
  loadKeyboardPort,
  loadPlayerCount,
  loadProfile,
  loadTurboHz,
  saveTurboHz,
  saveKeyboardPort,
  savePlayerCount,
} from '@erg/input'
import { PlayerView } from './player/PlayerView.tsx'
import { InputSettings } from './player/InputSettings.tsx'
import { NetplayView } from './netplay/NetplayView.tsx'
import { JoinRoom } from './netplay/JoinRoom.tsx'
import { coreAssets, requestedCore } from './player/loadCore.ts'
import { LoadingTestRom } from './dev/LoadingTestRom.tsx'

interface LoadedRom {
  name: string
  sha1: string
  bytes: Uint8Array
}

/**
 * 昵称：默认用 ROM 指纹前 4 位（同一 ROM 的两个人会撞名），
 * 因此拼上每位玩家本机的随机后缀——大厅里同名的两个人无法分辨谁是谁。
 */
function displayName(sha1: string): string {
  const key = 'erg.player-tag'
  let tag = globalThis.localStorage?.getItem(key) ?? ''
  if (!tag) {
    tag = String(Math.floor(1000 + Math.random() * 9000))
    try {
      globalThis.localStorage?.setItem(key, tag)
    } catch {
      // 隐私模式下 localStorage 不可用：退化为本次会话内的随机后缀
    }
  }
  return `玩家-${sha1.slice(0, 4)}${tag.slice(-2)}`
}

export function App() {
  const [loaded, setLoaded] = useState<LoadedRom | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [library, setLibrary] = useState<StoredRomMeta[]>([])
  const [busy, setBusy] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [profile, setProfile] = useState<InputProfile>(() => loadProfile())
  const [players, setPlayers] = useState<PlayerCount>(() => loadPlayerCount())
  const [keyboardPort, setKeyboardPort] = useState<KeyboardPort>(() => loadKeyboardPort())
  const [turboHz, setTurboHz] = useState<number>(() => loadTurboHz())
  const roomFromUrl = useMemo(
    () => new URLSearchParams(globalThis.location?.search ?? '').get('room') ?? '',
    [],
  )
  const expectedRomSha1 = useMemo(
    () => new URLSearchParams(globalThis.location?.search ?? '').get('rom') ?? '',
    [],
  )
  // 邀请链接里带文件名：受邀方据此确认"是不是同一个文件"（文件名只是提示，真正判定靠指纹）
  const expectedRomName = useMemo(
    () => new URLSearchParams(globalThis.location?.search ?? '').get('name') ?? '',
    [],
  )
  /** null = 非联机；'' = 联机大厅（未指定房间）；其它 = 直接进该房间 */
  const [netplayRoom, setNetplayRoom] = useState<string | null>(roomFromUrl ? roomFromUrl : null)

  const changeTurboHz = useCallback((hz: number) => {
    setTurboHz(hz)
    saveTurboHz(hz)
  }, [])

  const changePlayers = useCallback((count: PlayerCount) => {
    setPlayers(count)
    savePlayerCount(count)
  }, [])

  const changeKeyboardPort = useCallback((port: KeyboardPort) => {
    setKeyboardPort(port)
    saveKeyboardPort(port)
  }, [])
  const coreId = useMemo(() => requestedCore(), [])
  const coreBuildId = useMemo(() => {
    if (coreId === 'mock') return 'mock'
    try {
      return coreAssets(coreId).buildId
    } catch {
      return 'unknown'
    }
  }, [coreId])
  const store = useMemo(() => {
    try {
      return createRomStore()
    } catch {
      return null // 隐私模式等场景：降级为"本次可玩、不保存"
    }
  }, [])

  const refreshLibrary = useCallback(async () => {
    if (!store) return
    setLibrary(await store.list())
  }, [store])

  useEffect(() => {
    void refreshLibrary()
  }, [refreshLibrary])

  /**
   * 受邀者「零点击进房」：邀请链接带 ROM 指纹，本机 IndexedDB 里若有同一份，
   * 直接载入并进入大厅，不需要再拖文件。
   */
  useEffect(() => {
    if (!roomFromUrl || !expectedRomSha1 || !store || loaded) return
    let cancelled = false
    void (async () => {
      const list = await store.list()
      const hit = list.find((meta) => meta.sha1 === expectedRomSha1)
      if (!hit || cancelled) return
      const record = await store.get(hit.sha1)
      if (!record || cancelled) return
      setLoaded({ name: record.name, sha1: record.sha1, bytes: record.data })
      setNetplayRoom(roomFromUrl)
    })()
    return () => {
      cancelled = true
    }
  }, [expectedRomSha1, loaded, roomFromUrl, store])

  const openRom = useCallback(
    async (file: File) => {
      setError(null)
      setBusy(true)
      try {
        const bytes = new Uint8Array(await file.arrayBuffer())
        const validation = validateRom(bytes)
        if (!validation.supported || !validation.sizeMatches) {
          setError(validation.reason ?? 'ROM 校验失败')
          return
        }
        const sha1 = await computeRomSha1(bytes)
        if (roomFromUrl && expectedRomSha1 && sha1 !== expectedRomSha1) {
          // 进房前就拦掉"ROM 不一致"，比进游戏后 desync 更容易理解
          setError(
            `这份 ROM 与房间要求的不一致（房间：${expectedRomSha1.slice(0, 12)}… / 你选的：${sha1.slice(0, 12)}…）。联机必须使用完全相同的 ROM 文件。`,
          )
          return
        }
        setLoaded({ name: file.name, sha1, bytes })
        if (roomFromUrl) setNetplayRoom(roomFromUrl)
        await store?.put({ sha1, name: file.name, bytes: bytes.byteLength, header: validation.header }, bytes)
        await refreshLibrary()
      } catch (loadError) {
        setError(loadError instanceof Error ? loadError.message : String(loadError))
      } finally {
        setBusy(false)
      }
    },
    [expectedRomSha1, refreshLibrary, roomFromUrl, store],
  )

  const openStored = useCallback(
    async (meta: StoredRomMeta) => {
      if (!store) return
      setError(null)
      setBusy(true)
      try {
        const record = await store.get(meta.sha1)
        if (!record) {
          setError('本地副本已丢失，请重新拖入 ROM')
          return
        }
        if (roomFromUrl && expectedRomSha1 && record.sha1 !== expectedRomSha1) {
          setError(
            `这份 ROM 与房间要求的不一致（房间：${expectedRomSha1.slice(0, 12)}… / 你选的：${record.sha1.slice(0, 12)}…）。联机必须使用完全相同的 ROM 文件。`,
          )
          return
        }
        setLoaded({ name: record.name, sha1: record.sha1, bytes: record.data })
        if (roomFromUrl) setNetplayRoom(roomFromUrl)
      } finally {
        setBusy(false)
      }
    },
    [expectedRomSha1, roomFromUrl, store],
  )

  const settings = (
    <InputSettings
      open={settingsOpen}
      onClose={() => setSettingsOpen(false)}
      profile={profile}
      onProfileChange={setProfile}
      players={players}
      onPlayersChange={changePlayers}
      keyboardPort={keyboardPort}
      onKeyboardPortChange={changeKeyboardPort}
      turboHz={turboHz}
      onTurboHzChange={changeTurboHz}
    />
  )

  // 联机：URL 带 ?room=CODE 时直接进大厅（ROM 仍需本机提供）
  if (netplayRoom !== null && loaded) {
    return (
      <>
        <NetplayView
          coreId={coreId}
          coreBuildId={coreBuildId}
          rom={{ name: loaded.name, sha1: loaded.sha1, bytes: loaded.bytes }}
          displayName={displayName(loaded.sha1)}
          profile={profile}
          turboHz={turboHz}
          settingsOpen={settingsOpen}
          onOpenSettings={() => setSettingsOpen(true)}
          {...(netplayRoom ? { initialRoom: netplayRoom } : {})}
          onExit={() => {
            globalThis.history.replaceState(null, '', globalThis.location.pathname)
            setNetplayRoom(null)
            setLoaded(null)
          }}
        />
        {settings}
      </>
    )
  }

  if (loaded) {
    return (
      <>
        <PlayerView
          settingsOpen={settingsOpen}
          coreId={coreId}
          rom={loaded.bytes}
          romName={loaded.name}
          profile={profile}
          players={players}
          keyboardPort={keyboardPort}
          turboHz={turboHz}
          onExit={() => setLoaded(null)}
          onOpenSettings={() => setSettingsOpen(true)}
        />
        {settings}
      </>
    )
  }

  // 受邀方且本机还没有这份 ROM：只给一屏"选你的 ROM"，不要塞进落地页（反馈是"不知道该点哪"）
  if (roomFromUrl && !loaded) {
    return (
      <JoinRoom
        roomCode={roomFromUrl}
        expectedSha1={expectedRomSha1}
        expectedName={expectedRomName}
        autoJoining={Boolean(expectedRomSha1) && library.some((meta) => meta.sha1 === expectedRomSha1)}
        library={library}
        busy={busy}
        error={error}
        onPick={(file) => void openRom(file)}
        onPickStored={(meta) => void openStored(meta)}
        onBack={() => globalThis.history.replaceState(null, '', globalThis.location.pathname)}
      />
    )
  }

  return (
    <main className="landing">
      <header className="hero">
        <span className="hero-eyebrow">NES · 浏览器内运行 · 无需插件</span>
        {roomFromUrl && (
          <p className="join-banner" data-testid="join-banner">
            正在加入房间 <strong>{roomFromUrl}</strong>
            {expectedRomSha1 ? (
              <>
                {' '}
                · 需要 ROM 指纹 <strong>{expectedRomSha1.slice(0, 12)}…</strong>
                {library.some((meta) => meta.sha1 === expectedRomSha1)
                  ? '（本机已有，正在进入大厅…）'
                  : '（本机没有这份 ROM，请拖入同一个文件）'}
                {!library.some((meta) => meta.sha1 === expectedRomSha1) && (
                  <span className="join-banner-tip">
                    把这个 .nes 文件从你的另一台设备传过来即可（隔空投送 / 微信文件传输 / U 盘）——
                    文件只在你自己的设备之间移动，不经过我们的服务。
                  </span>
                )}
              </>
            ) : (
              ' —— 先选择你的 ROM 文件即可进入大厅。'
            )}
          </p>
        )}
        <h1>
          拖入你的 ROM，<em>开一局</em>。
        </h1>
        <p className="hero-lede">
          <strong>游戏文件只在你的浏览器里解析，永不上传。</strong>
          支持单人与邀请联机，内核以 WebAssembly 运行，跨平台行为一致。
        </p>
      </header>

      <div className="landing-grid">
        <section className="card">
          <h2>游戏库</h2>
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
              const file = event.dataTransfer.files[0]
              if (file) void openRom(file)
            }}
          >
            <div className="dropzone-icon" aria-hidden="true">
              ⤓
            </div>
            <strong>把 .nes 文件拖到这里</strong>
            <span className="dropzone-note">文件不会离开这台设备 · 仅在本地解析与缓存</span>
            <div className="dropzone-actions">
              <label className="pick">
                <span>选择文件</span>
                <input
                  type="file"
                  accept=".nes"
                  data-testid="rom-input"
                  onChange={(event) => {
                    const file = event.target.files?.[0]
                    if (file) void openRom(file)
                  }}
                />
              </label>
              <LoadingTestRom disabled={busy} onLoad={(bytes) => void openRom(bytes)} />
            </div>
          </section>

          {busy && <p className="hint">处理中…</p>}
          {error && (
            <p className="alert" role="alert" data-testid="rom-error">
              {error}
            </p>
          )}

          {library.length > 0 && (
            <div className="library-list" data-testid="library" style={{ marginTop: 16 }}>
              <h2>
                本机 ROM <span className="count">{library.length}</span>
              </h2>
              {/* 受邀方：把"邀请要求的这一份"排在最前并标注，避免在库里挑错文件 */}
              {[...library]
                .sort((a, b) => (a.sha1 === expectedRomSha1 ? -1 : b.sha1 === expectedRomSha1 ? 1 : 0))
                .map((meta) => (
                  <div
                    className={`library-item${meta.sha1 === expectedRomSha1 ? ' needed' : ''}`}
                    key={meta.sha1}
                  >
                    <button type="button" className="library-play" onClick={() => void openStored(meta)}>
                      {meta.name}
                      {meta.sha1 === expectedRomSha1 && (
                        <span className="needed-badge" data-testid="library-needed">
                          邀请所需
                        </span>
                      )}
                      <span className="library-meta">
                        mapper {meta.header.mapper} · {shortFingerprint(meta.sha1)} ·{' '}
                        {(meta.bytes / 1024).toFixed(0)}KB
                      </span>
                    </button>
                    <button
                      type="button"
                      className="ghost"
                      onClick={async () => {
                        await store?.remove(meta.sha1)
                        await refreshLibrary()
                      }}
                    >
                      删除
                    </button>
                  </div>
                ))}
              <div className="library-foot">
                <button
                  type="button"
                  className="ghost"
                  onClick={async () => {
                    await store?.clear()
                    await refreshLibrary()
                  }}
                >
                  清空本机缓存
                </button>
              </div>
            </div>
          )}
        </section>

        <section className="card">
          <h2>怎么玩</h2>
          <ul className="controls-list" data-testid="quickhelp">
            <li className="control-row">
              <span className="control-label">移动</span>
              <span className="control-keys">
                <kbd>W</kbd>
                <kbd>A</kbd>
                <kbd>S</kbd>
                <kbd>D</kbd>
              </span>
            </li>
            <li className="control-row">
              <span className="control-label">射击 / 跳跃</span>
              <span className="control-keys">
                <kbd>J</kbd>
                <kbd>K</kbd>
              </span>
            </li>
            <li className="control-row">
              <span className="control-label">连发</span>
              <span className="control-keys">
                <kbd>L</kbd>
                <span className="sep">/</span>
                <kbd>;</kbd>
              </span>
            </li>
            <li className="control-row">
              <span className="control-label">开始 / 选择</span>
              <span className="control-keys">
                <kbd>I</kbd>
                <kbd>U</kbd>
              </span>
            </li>
            <li className="control-row">
              <span className="control-label">手柄</span>
              <span className="control-keys">
                <kbd>十字键</kbd>
                <kbd>A/B</kbd>
                <kbd>X/Y 连发</kbd>
                <kbd>Start</kbd>
              </span>
            </li>
          </ul>

          <ul className="tips">
            <li>习惯右手方向键？设置里可切到「方向键 + Z/X」布局，也可以逐键自定义。</li>
            <li>双人时另一人请用手柄（同一块键盘只属于一位玩家）。</li>
            <li>连发频率在设置里可调（10 / 15 / 20 / 30 Hz）。</li>
          </ul>

          <div className="card-actions">
            <button type="button" onClick={() => setSettingsOpen(true)} data-testid="open-settings-landing">
              按键说明与设置
            </button>
            <button
              type="button"
              disabled={library.length === 0}
              title={library.length === 0 ? '先拖入一个 ROM' : '创建房间并邀请好友'}
              onClick={() => {
                const first = library[0]
                if (!first) return
                setNetplayRoom('')
                void openStored(first)
              }}
              data-testid="landing-netplay"
            >
              联机开一局
            </button>
          </div>
        </section>
      </div>

      {settings}

      <footer className="site-foot" data-testid="build-meta">
        <span>内核 {coreId} · 帧率以内核上报为准</span>
        <span>ROM 不出设备 · 无账号 · 无上传接口</span>
      </footer>
    </main>
  )
}
