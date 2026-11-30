import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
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
import { JoinRoom } from './netplay/JoinRoom.tsx'
import { RomReady } from './home/RomReady.tsx'
import { HOMEBREW_GAMES, findGame, type HomebrewGame } from './games/catalog.ts'
import { coreAssets, requestedCore } from './player/loadCore.ts'
import { Home } from './home/Home.tsx'
import { installDevModeShortcut, isDevMode } from './dev/devmode.ts'
import { displayName } from './app/display-name.ts'
import { readUrlParams } from './app/url-params.ts'
import { useRomLibrary } from './app/useRomLibrary.ts'

interface LoadedRom {
  name: string
  sha1: string
  bytes: Uint8Array
  /** 来自内置免费游戏时记录 id：邀请链接用它让受邀方零点击拿到同一份 ROM */
  gameId?: string
}

export function App() {
  const [loaded, setLoaded] = useState<LoadedRom | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [profile, setProfile] = useState<InputProfile>(() => loadProfile())
  const [players, setPlayers] = useState<PlayerCount>(() => loadPlayerCount())
  const [keyboardPort, setKeyboardPort] = useState<KeyboardPort>(() => loadKeyboardPort())
  const [turboHz, setTurboHz] = useState<number>(() => loadTurboHz())
  // 一次解析全部 URL 参数（邀请码/指纹/文件名/内置游戏）—— 规则见 app/url-params.ts
  const urlParams = useMemo(() => readUrlParams(globalThis.location?.search), [])
  const roomFromUrl = urlParams.room
  const expectedRomSha1 = urlParams.romSha1
  // 邀请链接里带文件名：受邀方据此确认"是不是同一个文件"（文件名只是提示，真正判定靠指纹）
  const expectedRomName = urlParams.romName
  /** 邀请链接里的内置游戏 id（`?game=`）：受邀方无需任何文件即可加入 */
  const gameFromUrl = urlParams.game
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
    gameId?: string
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

  /**
   * 取内置游戏的字节并校验指纹（目录里记了 sha1：文件被改过就拒绝运行）。
   * 单独抽出来是因为"大厅里换游戏"也要用同一条路径，避免两份校验逻辑各说各话。
   */
  const fetchGameBytes = useCallback(async (game: HomebrewGame): Promise<Uint8Array> => {
    const response = await fetch(game.file)
    if (!response.ok) throw new Error(`内置游戏加载失败（HTTP ${response.status}）`)
    const bytes = new Uint8Array(await response.arrayBuffer())
    const validation = validateRom(bytes)
    if (!validation.supported) throw new Error(validation.reason ?? '内置游戏校验失败')
    const sha1 = await computeRomSha1(bytes)
    if (sha1 !== game.sha1) throw new Error(`内置游戏 ${game.title} 校验失败（指纹不匹配），请刷新页面重试`)
    return bytes
  }, [])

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
   * 打开内置免费游戏。
   *
   * 这是"没有 ROM 也能开一局"的唯一合法入口：作品都是可再分发的开源游戏（见 games/catalog.ts），
   * 联机时双方用同一份内置文件，指纹天然一致 —— 受邀方**不需要任何文件**。
   */
  const openGame = useCallback(
    async (game: HomebrewGame, mode: 'single' | 'netplay' | 'ask' | 'join' = 'ask') => {
      setError(null)
      setBusy(true)
      try {
        const bytes = await fetchGameBytes(game)
        const validation = validateRom(bytes)
        if (!validation.supported) {
          setError(validation.reason ?? '内置游戏校验失败')
          return
        }
        const sha1 = game.sha1
        if (mode === 'ask') {
          setPicked({
            meta: {
              sha1,
              name: game.title,
              bytes: bytes.byteLength,
              header: validation.header,
              addedAt: Date.now(),
            },
            bytes,
            gameId: game.id,
          })
          return
        }
        setLoaded({ name: game.title, sha1, bytes, gameId: game.id })
        if (mode === 'netplay') setNetplayRoom('')
        if (mode === 'join') setNetplayRoom(joinCode)
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause))
      } finally {
        setBusy(false)
      }
    },
    [fetchGameBytes, joinCode],
  )

  /**
   * 联机大厅里"换游戏"：把本机运行的 ROM 换到房间要的那一份。
   *
   * 只认两种来源：内置免费游戏（id 命中且指纹一致）或本机 ROM 库里已有同一份指纹。
   * 两条都拿不到就返回 false —— 上层会提示用户自己选文件，而不是悄悄留在旧 ROM 上
   * （那会在开局瞬间变成 desync，最难排查）。
   */
  const adoptTarget = useCallback(
    async (target: { romSha1: string; romName?: string; gameId?: string }): Promise<boolean> => {
      setError(null)
      const game = target.gameId ? findGame(target.gameId) : undefined
      if (game && game.sha1 === target.romSha1) {
        try {
          const bytes = await fetchGameBytes(game)
          setLoaded({ name: game.title, sha1: game.sha1, bytes, gameId: game.id })
          return true
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : String(cause))
          return false
        }
      }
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
    [fetchGameBytes, libraryStore],
  )

  /** 大厅里用户自己选文件：校验指纹必须与房间要的一致 */
  const adoptFile = useCallback(
    async (file: File, expectedSha1: string): Promise<boolean> => {
      try {
        const bytes = new Uint8Array(await file.arrayBuffer())
        const validation = validateRom(bytes)
        if (!validation.supported || !validation.sizeMatches) {
          setError(validation.reason ?? 'ROM 校验失败')
          return false
        }
        const sha1 = await computeRomSha1(bytes)
        if (sha1 !== expectedSha1) {
          setError('这份 ROM 与房间要求的不一致（联机必须使用完全相同的文件）')
          return false
        }
        await libraryStore.put(
          { sha1, name: file.name, bytes: bytes.byteLength, header: validation.header },
          bytes,
        )
        setLoaded({ name: file.name, sha1, bytes })
        return true
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause))
        return false
      }
    },
    [libraryStore],
  )

  /**
   * 邀请链接带 `?game=`（内置免费游戏）：受邀方零点击进入，不需要任何文件。
   *
   * **每个链接只自动开一次**（`autoOpenedGame`）。否则退出对局后 `loaded` 变 null、
   * 这个 effect 会再次触发，把用户从首页拽回"单人或联机"的选择页 ——
   * 真机表现是"点了离开对局，却退不出来"。
   */
  const autoOpenedGame = useRef<string | null>(null)
  useEffect(() => {
    if (!gameFromUrl || loaded) return
    if (autoOpenedGame.current === gameFromUrl) return
    const game = findGame(gameFromUrl)
    if (!game) return
    autoOpenedGame.current = gameFromUrl
    void openGame(game, joinCode ? 'join' : 'ask')
  }, [gameFromUrl, joinCode, loaded, openGame])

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

  // 联机：URL 带 ?room=CODE 时直接进大厅（ROM 仍需本机提供）
  if (netplayRoom !== null && loaded) {
    return (
      <>
        <NetplayView
          coreId={coreId}
          coreBuildId={coreBuildId}
          rom={{ name: loaded.name, sha1: loaded.sha1, bytes: loaded.bytes }}
          displayName={displayName(loaded.sha1)}
          {...(loaded.gameId ? { gameId: loaded.gameId } : {})}
          profile={profile}
          turboHz={turboHz}
          settingsOpen={settingsOpen}
          onOpenSettings={() => setSettingsOpen(true)}
          {...(netplayRoom ? { initialRoom: netplayRoom } : {})}
          library={library}
          onTargetChange={adoptTarget}
          onPickRomFile={adoptFile}
          {...(urlParams.spectate ? { spectator: true } : {})}
          onExit={() => {
            globalThis.history.replaceState(null, '', globalThis.location.pathname)
            setJoinCode('')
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
              ...(picked.gameId ? { gameId: picked.gameId } : {}),
            })
            setPicked(null)
          }}
          onNetplay={() => {
            setNetplayRoom('')
            setLoaded({
              name: picked.meta.name,
              sha1: picked.meta.sha1,
              bytes: picked.bytes,
              ...(picked.gameId ? { gameId: picked.gameId } : {}),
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

  // 受邀方且本机还没有这份 ROM：只给一屏"选你的 ROM"，不要塞进落地页（反馈是"不知道该点哪"）
  if (joinCode && !loaded) {
    return (
      <JoinRoom
        roomCode={joinCode}
        expectedSha1={expectedRomSha1}
        expectedName={expectedRomName}
        autoJoining={Boolean(expectedRomSha1) && library.some((meta) => meta.sha1 === expectedRomSha1)}
        library={library}
        busy={busy}
        error={error}
        onPick={(file) => void openRom(file)}
        onPickStored={(meta) => void openStored(meta)}
        onBack={() => {
          globalThis.history.replaceState(null, '', globalThis.location.pathname)
          setJoinCode('')
        }}
      />
    )
  }

  return (
    <>
      <Home
        games={HOMEBREW_GAMES}
        onPlayGame={(game, mode) => void openGame(game, mode)}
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
        onImport={(files, onProgress) => libraryStore.importFiles(files, onProgress)}
        libraryTotals={libraryStore.totals}
        onOpenSettings={() => setSettingsOpen(true)}
      />
      {settings}
    </>
  )
}
