import { useEffect, useState } from 'react'
import {
  type InputProfile,
  type JoypadButton,
  type PlayerCount,
  BUTTON_LABELS,
  PRESETS,
  addKey,
  bindKey,
  detectPreset,
  findConflicts,
  keyLabel,
  listBindings,
  saveProfile,
  unbindKey,
} from '@erg/input'

export interface InputSettingsProps {
  open: boolean
  onClose(): void
  profile: InputProfile
  onProfileChange(profile: InputProfile): void
  localPlayers: PlayerCount
  onLocalPlayersChange(count: PlayerCount): void
}

/** 面板里展示的按钮（按操作频率排序，其余按钮仍可通过自定义追加） */
const LISTED_BUTTONS: JoypadButton[] = ['up', 'down', 'left', 'right', 'b', 'a', 'start', 'select']

type Listening = { port: 0 | 1; button: JoypadButton; mode: 'replace' | 'add' }

/**
 * 按键说明 + 设置面板。
 *
 * 设计目标：玩家打开就能看懂"我现在按哪个键会发生什么"，并且随时能改。
 *  - 预设：主流（方向键 + Z/X，RetroArch 风格）/ 左手（WASD + J/K）/ 自定义
 *  - 每个按钮可挂多个键（例如方向键与 WASD 同时用于移动），也可逐个删除
 *  - 改键是监听模式：按下即生效，Esc 取消
 */
export function InputSettings(props: InputSettingsProps) {
  const { open, onClose, profile, onProfileChange, localPlayers, onLocalPlayersChange } = props
  const [listening, setListening] = useState<Listening | null>(null)

  useEffect(() => {
    if (!listening) return
    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault()
      event.stopPropagation()
      if (event.code === 'Escape') {
        setListening(null)
        return
      }
      const next =
        listening.mode === 'replace'
          ? bindKey(profile, listening.port, event.code, listening.button)
          : addKey(profile, listening.port, event.code, listening.button)
      onProfileChange(next)
      saveProfile(next)
      setListening(null)
    }
    globalThis.addEventListener('keydown', onKeyDown, { capture: true })
    return () => globalThis.removeEventListener('keydown', onKeyDown, { capture: true })
  }, [listening, onProfileChange, profile])

  if (!open) return null

  const conflicts = findConflicts(profile)
  const preset = detectPreset(profile)
  const ports: Array<0 | 1> = localPlayers === 2 ? [0, 1] : [0]

  const applyPreset = (key: 'mainstream' | 'leftHand') => {
    onProfileChange(PRESETS[key])
    saveProfile(PRESETS[key])
  }

  return (
    <div className="sheet" role="dialog" aria-modal="true" aria-label="按键设置" data-testid="input-settings">
      <div className="sheet-body">
        <header className="sheet-head">
          <h2>按键说明与设置</h2>
          <button type="button" onClick={onClose} data-testid="input-settings-close">
            关闭
          </button>
        </header>

        <section className="settings-row">
          <span>玩家人数</span>
          <div className="segmented" role="group" aria-label="玩家人数">
            <button
              type="button"
              data-testid="players-1"
              aria-pressed={localPlayers === 1}
              onClick={() => onLocalPlayersChange(1)}
            >
              单人
            </button>
            <button
              type="button"
              data-testid="players-2"
              aria-pressed={localPlayers === 2}
              onClick={() => onLocalPlayersChange(2)}
            >
              同机双人
            </button>
          </div>
        </section>

        <section className="settings-row">
          <span>键位预设</span>
          <div className="segmented" role="group" aria-label="键位预设">
            <button
              type="button"
              data-testid="preset-mainstream"
              aria-pressed={preset === 'mainstream'}
              onClick={() => applyPreset('mainstream')}
            >
              主流（方向键 + Z/X）
            </button>
            <button
              type="button"
              data-testid="preset-leftHand"
              aria-pressed={preset === 'leftHand'}
              onClick={() => applyPreset('leftHand')}
            >
              左手（WASD + J/K）
            </button>
            <button type="button" aria-pressed={preset === 'custom'} disabled>
              自定义
            </button>
          </div>
        </section>

        {localPlayers === 1 && (
          <p className="note" data-testid="single-player-note">
            单人模式只读取「玩家 1」的按键。玩家 2 的默认键不会生效，因此不会再出现 WASD / J / K
            误操作的情况。
          </p>
        )}

        {conflicts.length > 0 && (
          <p className="warn" data-testid="key-conflicts">
            注意：{conflicts.map((item) => `${keyLabel(item.code)} 同时绑定了两个玩家`).join('；')}
            ，同机双人时两人会抢同一个键。
          </p>
        )}

        {ports.map((port) => (
          <section key={port} className="settings-port" data-testid={`port-${port}`}>
            <h3>玩家 {port + 1}</h3>
            <ul className="bindings">
              {listBindings(profile, port)
                .filter((binding) => LISTED_BUTTONS.includes(binding.button))
                .map((binding) => (
                  <li key={binding.button}>
                    <span className="binding-name">{BUTTON_LABELS[binding.button]}</span>
                    <span className="binding-keys">
                      {binding.codes.length === 0 ? (
                        <em>未绑定</em>
                      ) : (
                        binding.codes.map((code) => (
                          <button
                            key={code}
                            type="button"
                            className="key-chip"
                            title="点击移除"
                            data-testid={`unbind-p${port}-${binding.button}-${code}`}
                            onClick={() => {
                              const next = unbindKey(profile, port, code)
                              onProfileChange(next)
                              saveProfile(next)
                            }}
                          >
                            {keyLabel(code)} ×
                          </button>
                        ))
                      )}
                    </span>
                    <span className="binding-actions">
                      <button
                        type="button"
                        data-testid={`rebind-p${port}-${binding.button}`}
                        onClick={() => setListening({ port, button: binding.button, mode: 'replace' })}
                      >
                        {listening?.port === port && listening.button === binding.button ? '请按键…' : '改键'}
                      </button>
                      <button
                        type="button"
                        data-testid={`addkey-p${port}-${binding.button}`}
                        onClick={() => setListening({ port, button: binding.button, mode: 'add' })}
                      >
                        + 添加
                      </button>
                    </span>
                  </li>
                ))}
            </ul>
          </section>
        ))}

        <section className="settings-port">
          <h3>手柄（无需配置）</h3>
          <ul className="bindings">
            <li>
              <span className="binding-name">方向</span>
              <span className="binding-keys">
                <kbd>十字键</kbd>
                <kbd>左摇杆</kbd>
              </span>
            </li>
            <li>
              <span className="binding-name">A（跳跃）/ B（射击）</span>
              <span className="binding-keys">
                <kbd>A</kbd>
                <kbd>B</kbd>
                <kbd>Y</kbd>
                <kbd>X</kbd>
              </span>
            </li>
            <li>
              <span className="binding-name">Start / Select</span>
              <span className="binding-keys">
                <kbd>Start</kbd>
                <kbd>Back</kbd>
              </span>
            </li>
          </ul>
        </section>

        <footer className="sheet-foot">
          <button
            type="button"
            data-testid="input-settings-reset"
            onClick={() => {
              onProfileChange(PRESETS.mainstream)
              saveProfile(PRESETS.mainstream)
            }}
          >
            恢复默认（主流键位）
          </button>
        </footer>
      </div>
    </div>
  )
}
