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
import { requestedCore } from './player/loadCore.ts'
import { LoadingTestRom } from './dev/LoadingTestRom.tsx'

interface LoadedRom {
  name: string
  sha1: string
  bytes: Uint8Array
}

export function App() {
  const [loaded, setLoaded] = useState<LoadedRom | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [library, setLibrary] = useState<StoredRomMeta[]>([])
  const [busy, setBusy] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [profile, setProfile] = useState<InputProfile>(() => loadProfile())
  const [players, setPlayers] = useState<PlayerCount>(() => loadPlayerCount())
  const [keyboardPort, setKeyboardPort] = useState<KeyboardPort>(() => loadKeyboardPort())
  const [turboHz, setTurboHz] = useState<number>(() => loadTurboHz())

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
        setLoaded({ name: file.name, sha1, bytes })
        await store?.put({ sha1, name: file.name, bytes: bytes.byteLength, header: validation.header }, bytes)
        await refreshLibrary()
      } catch (loadError) {
        setError(loadError instanceof Error ? loadError.message : String(loadError))
      } finally {
        setBusy(false)
      }
    },
    [refreshLibrary, store],
  )

  const openStored = useCallback(
    async (meta: StoredRomMeta) => {
      if (!store) return
      setBusy(true)
      try {
        const record = await store.get(meta.sha1)
        if (!record) {
          setError('本地副本已丢失，请重新拖入 ROM')
          return
        }
        setLoaded({ name: record.name, sha1: record.sha1, bytes: record.data })
      } finally {
        setBusy(false)
      }
    },
    [store],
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

  if (loaded) {
    return (
      <>
        <PlayerView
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

  return (
    <main>
      <h1>EasyRetroGame</h1>
      <p className="tagline">
        拖入你自己的 ROM，和朋友开一局。
        <br />
        游戏文件只在你的浏览器里解析，<strong>永不上传</strong>。
      </p>

      <section
        className="dropzone"
        data-testid="rom-dropzone"
        aria-label="ROM 拖拽区"
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => {
          event.preventDefault()
          const file = event.dataTransfer.files[0]
          if (file) void openRom(file)
        }}
      >
        <strong>把 .nes 文件拖到这里</strong>
        <label className="pick">
          或选择文件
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
      </section>

      {busy && <p className="hint">处理中…</p>}
      {error && (
        <p className="error" role="alert" data-testid="rom-error">
          {error}
        </p>
      )}

      <section className="quickhelp" data-testid="quickhelp">
        <h2>怎么玩</h2>
        <ul>
          <li>
            <kbd>W</kbd>
            <kbd>A</kbd>
            <kbd>S</kbd>
            <kbd>D</kbd> 移动 · <kbd>J</kbd> 射击 · <kbd>K</kbd> 跳跃 · <kbd>L</kbd> 连发射击 · <kbd>;</kbd>{' '}
            连发跳跃 · <kbd>I</kbd> 开始
          </li>
          <li>习惯右手方向键？设置里可切到「方向键 + Z/X」布局</li>
          <li>双人时另一人请用手柄（键盘属于其中一位玩家）</li>
          <li>手柄：十字键/左摇杆 + A/B（跳跃/射击）+ Start/Back</li>
        </ul>
        <button type="button" onClick={() => setSettingsOpen(true)} data-testid="open-settings-landing">
          按键说明与设置
        </button>
      </section>

      {library.length > 0 && (
        <section className="library" data-testid="library">
          <h2>本机 ROM（仅存在这台设备）</h2>
          <ul>
            {library.map((meta) => (
              <li key={meta.sha1}>
                <button type="button" onClick={() => void openStored(meta)}>
                  {meta.name}
                </button>
                <small>
                  mapper {meta.header.mapper} · {shortFingerprint(meta.sha1)} ·{' '}
                  {(meta.bytes / 1024).toFixed(0)}KB
                </small>
                <button
                  type="button"
                  className="link"
                  onClick={async () => {
                    await store?.remove(meta.sha1)
                    await refreshLibrary()
                  }}
                >
                  删除
                </button>
              </li>
            ))}
          </ul>
          <button
            type="button"
            className="link"
            onClick={async () => {
              await store?.clear()
              await refreshLibrary()
            }}
          >
            清空本地
          </button>
        </section>
      )}

      {settings}

      <div className="meta" data-testid="build-meta">
        <div>
          内核：<code>{coreId}</code> · 帧率以内核上报为准
        </div>
        <div>ROM 不出设备 · 无账号 · 无上传接口</div>
      </div>
    </main>
  )
}
