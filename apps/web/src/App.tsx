import { useCallback, useEffect, useMemo, useState } from 'react'
import { computeRomSha1, validateRom } from '@erg/rom'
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
import { RomReady } from './home/RomReady.tsx'
import { coreAssets, requestedCore } from './player/loadCore.ts'
import { Home, type RomViewState } from './home/Home.tsx'
import { installDevModeShortcut, isDevMode } from './dev/devmode.ts'
import { displayName } from './app/display-name.ts'
import { readUrlParams } from './app/url-params.ts'
import { useRomLibrary } from './app/useRomLibrary.ts'

interface LoadedRom {
  name: string
  sha1: string
  bytes: Uint8Array
}

export function App() {
  const [loaded, setLoaded] = useState<LoadedRom | null>(null)
  /**
   * 房主直传过来、只存在于内存里的 ROM（ADR 0003 第五次决议）。
   * 与 `loaded` 的区别只有一个：**不写 IndexedDB**，退出对局即丢。
   */
  const [handoffRom, setHandoffRom] = useState<LoadedRom | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [profile, setProfile] = useState<InputProfile>(() => loadProfile())
  const [players, setPlayers] = useState<PlayerCount>(() => loadPlayerCount())
  const [keyboardPort, setKeyboardPort] = useState<KeyboardPort>(() => loadKeyboardPort())
  const [turboHz, setTurboHz] = useState<number>(() => loadTurboHz())
  /**
   * 首页检索状态放在 App：进入播放器/联机时 Home 会卸载，回到首页必须保留
   * 搜索词、筛选、排序和页码，而不是让用户重新找一遍。
   */
  const [romView, setRomView] = useState<RomViewState>({
    query: '',
    filter: 'all',
    sort: 'recent',
    page: 0,
  })
  // 一次解析全部 URL 参数（邀请码/指纹/文件名/观战）—— 规则见 app/url-params.ts
  const urlParams = useMemo(() => readUrlParams(globalThis.location?.search), [])
  const roomFromUrl = urlParams.room
  const expectedRomSha1 = urlParams.romSha1
  /** null = 非联机；'' = 联机大厅（未指定房间）；其它 = 直接进该房间 */
  const [netplayRoom, setNetplayRoom] = useState<string | null>(roomFromUrl ? roomFromUrl : null)
  /**
   * 当前"邀请链接带来的房间码"。
   *
   * 必须是**可变状态**而不是只读 URL 快照：退出对局后要清空，
   * 否则从邀请链接进来一次后，再点「邀请联机」会被送回那个（可能已过期的）旧房间。
   */
  const [joinCode, setJoinCode] = useState(roomFromUrl)
  /**
   * 刚从文件系统选好的 ROM（还没决定单人还是联机）。
   *
   * 以前这里直接 setLoaded → 冲进单人播放器，想联机只能退出重来。
   * "单人 / 联机"是最上层的分叉，交回给用户选。
   */
  const [picked, setPicked] = useState<{
    meta: StoredRomMeta
    bytes: Uint8Array
  } | null>(null)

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
  // `?core=mock` 仅供开发/e2e；正式版一律使用真实内核（避免发布版出现伪造画面）
  const coreId = useMemo(() => {
    const requested = requestedCore()
    // `?core=mock` 是伪造内核：只在开发者模式打开时生效，避免线上被一个 URL 变成假画面
    return requested === 'mock' && !isDevMode() ? 'quicknes' : requested
  }, [])
  const coreBuildId = useMemo(() => {
    if (coreId === 'mock') return 'mock'
    try {
      return coreAssets(coreId).buildId
    } catch {
      return 'unknown'
    }
  }, [coreId])
  const libraryStore = useRomLibrary()
  const library = libraryStore.entries

  /**
   * 受邀者「零点击进房」：邀请链接带 ROM 指纹，本机 IndexedDB 里若有同一份，
   * 直接载入并进入大厅，不需要再拖文件。
   */
  useEffect(() => {
    if (!joinCode || !expectedRomSha1 || !libraryStore.available || loaded) return
    let cancelled = false
    void (async () => {
      const hit = await libraryStore.find(expectedRomSha1)
      if (!hit || cancelled) return
      const bytes = await libraryStore.read(hit.sha1)
      if (!bytes || cancelled) return
      setLoaded({ name: hit.name, sha1: hit.sha1, bytes })
      setNetplayRoom(joinCode)
    })()
    return () => {
      cancelled = true
    }
  }, [expectedRomSha1, joinCode, loaded, libraryStore])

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
        if (joinCode && expectedRomSha1 && sha1 !== expectedRomSha1) {
          // 进房前就拦掉"ROM 不一致"，比进游戏后 desync 更容易理解
          setError(
            `这份 ROM 与房间要求的不一致（房间：${expectedRomSha1.slice(0, 12)}… / 你选的：${sha1.slice(0, 12)}…）。联机必须使用完全相同的 ROM 文件。`,
          )
          return
        }
        await libraryStore.put(
          { sha1, name: file.name, bytes: bytes.byteLength, header: validation.header },
          bytes,
        )
        if (joinCode) {
          // 受邀进房：不用再问"单人还是联机"
          setLoaded({ name: file.name, sha1, bytes })
          setNetplayRoom(joinCode)
        } else {
          setPicked({
            meta: {
              sha1,
              name: file.name,
              bytes: bytes.byteLength,
              header: validation.header,
              addedAt: Date.now(),
            },
            bytes,
          })
        }
      } catch (loadError) {
        setError(loadError instanceof Error ? loadError.message : String(loadError))
      } finally {
        setBusy(false)
      }
    },
    [expectedRomSha1, joinCode, libraryStore],
  )

  const openStored = useCallback(
    async (meta: StoredRomMeta) => {
      if (!libraryStore.available) return
      setError(null)
      setBusy(true)
      try {
        const data = await libraryStore.read(meta.sha1)
        if (!data) {
          setError('本地副本已丢失，请重新拖入 ROM')
          return
        }
        if (joinCode && expectedRomSha1 && meta.sha1 !== expectedRomSha1) {
          setError(
            `这份 ROM 与房间要求的不一致（房间：${expectedRomSha1.slice(0, 12)}… / 你选的：${meta.sha1.slice(0, 12)}…）。联机必须使用完全相同的 ROM 文件。`,
          )
          return
        }
        setLoaded({ name: meta.name, sha1: meta.sha1, bytes: data })
        if (joinCode) setNetplayRoom(joinCode)
      } finally {
        setBusy(false)
      }
    },
    [expectedRomSha1, joinCode, libraryStore],
  )

  /**
   * 联机大厅里"换游戏"：把本机运行的 ROM 换到房间要的那一份。
   *
   * 只认本机 ROM 库里有同一份指纹；没有就返回 false —— 上层会让房主直传，
   * 或者提示用户自己选文件。绝不在"悄悄留在旧 ROM 上"的情况下继续（开局瞬间必 desync）。
   */
  const adoptTarget = useCallback(
    async (target: { romSha1: string; romName?: string }): Promise<boolean> => {
      setError(null)
      const hit = await libraryStore.find(target.romSha1)
      if (hit) {
        const bytes = await libraryStore.read(hit.sha1)
        if (bytes) {
          setLoaded({ name: hit.name, sha1: hit.sha1, bytes })
          return true
        }
      }
      return false
    },
    [libraryStore],
  )

  /**
   * 大厅里用户自己选文件：校验指纹必须与房间要的一致。
   *
   * 返回 `null` = 成功；返回字符串 = 给用户看的原因（在大厅里就地显示，
   * 因为此时页面已经是大厅，App 的全局 error 不会渲染出来）。
   */
  const adoptFile = useCallback(
    async (file: File, expectedSha1: string): Promise<string | null> => {
      try {
        const bytes = new Uint8Array(await file.arrayBuffer())
        const validation = validateRom(bytes)
        if (!validation.supported || !validation.sizeMatches) {
          const reason = validation.reason ?? 'ROM 校验失败'
          setError(reason)
          return reason
        }
        const sha1 = await computeRomSha1(bytes)
        if (sha1 !== expectedSha1) {
          const reason = `这份 ROM 与房间要的不一致（房间：${expectedSha1.slice(0, 12)}… / 你的：${sha1.slice(0, 12)}…）`
          setError(reason)
          return reason
        }
        await libraryStore.put(
          { sha1, name: file.name, bytes: bytes.byteLength, header: validation.header },
          bytes,
        )
        setLoaded({ name: file.name, sha1, bytes })
        return null
      } catch (cause) {
        const reason = cause instanceof Error ? cause.message : String(cause)
        setError(reason)
        return reason
      }
    },
    [libraryStore],
  )

  // 开发者模式快捷键：`Ctrl/Cmd + Alt + Shift + D`（页面任意位置都生效，含游戏内）
  useEffect(() => installDevModeShortcut(), [])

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
      netplay={netplayRoom !== null}
    />
  )

  // 联机：URL 带 ?room=CODE 时直接进大厅（ROM 可以是本机库里的，也可以是房主刚传过来的）
  const activeRom = loaded ?? handoffRom
  if (netplayRoom !== null) {
    return (
      <>
        <NetplayView
          coreId={coreId}
          coreBuildId={coreBuildId}
          rom={activeRom ? { name: activeRom.name, sha1: activeRom.sha1, bytes: activeRom.bytes } : null}
          displayName={displayName(activeRom?.sha1 ?? 'handoff')}
          profile={profile}
          turboHz={turboHz}
          settingsOpen={settingsOpen}
          onOpenSettings={() => setSettingsOpen(true)}
          {...(netplayRoom ? { initialRoom: netplayRoom } : {})}
          library={library}
          onTargetChange={adoptTarget}
          onPickRomFile={adoptFile}
          onRomReceived={(rom) => setHandoffRom({ ...rom })}
          {...(urlParams.spectate ? { spectator: true } : {})}
          onExit={() => {
            globalThis.history.replaceState(null, '', globalThis.location.pathname)
            setJoinCode('')
            setNetplayRoom(null)
            setLoaded(null)
            setHandoffRom(null)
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
          romSha1={loaded.sha1}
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

  // 刚选好 ROM：先问"自己玩还是和朋友玩"，不要替用户决定
  if (picked && !loaded) {
    return (
      <>
        <RomReady
          rom={picked.meta}
          onSingle={() => {
            setLoaded({
              name: picked.meta.name,
              sha1: picked.meta.sha1,
              bytes: picked.bytes,
            })
            setPicked(null)
          }}
          onNetplay={() => {
            setNetplayRoom('')
            setLoaded({
              name: picked.meta.name,
              sha1: picked.meta.sha1,
              bytes: picked.bytes,
            })
            setPicked(null)
          }}
          onBack={() => {
            setPicked(null)
            setError(null)
          }}
        />
        {settings}
      </>
    )
  }

  return (
    <>
      <Home
        view={romView}
        onViewChange={(patch) => setRomView((previous) => ({ ...previous, ...patch }))}
        library={library}
        expectedSha1={expectedRomSha1}
        busy={busy}
        error={error}
        coreId={coreId}
        onPick={(file) => void openRom(file)}
        onPlay={(meta) => void openStored(meta)}
        onNetplay={(meta) => {
          setNetplayRoom('')
          void openStored(meta)
        }}
        onRemoveMany={(metas) => {
          void libraryStore.removeMany(metas.map((meta) => meta.sha1))
        }}
        onImport={(files, onProgress, signal) => libraryStore.importFiles(files, onProgress, signal)}
        libraryTotals={libraryStore.totals}
        onOpenSettings={() => setSettingsOpen(true)}
      />
      {settings}
    </>
  )
}
