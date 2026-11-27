import { useEffect, useState } from 'react'
import {
  TURBO_HZ_OPTIONS,
  turboConfigFromHz,
  type InputProfile,
  type JoypadButton,
  type KeyboardPort,
  type KeyboardPresetId,
  type PlayerCount,
  BUTTON_LABELS,
  KEYBOARD_PRESETS,
  addKey,
  applyPreset,
  bindKey,
  bitsForProfile,
  describePortSources,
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
  players: PlayerCount
  onPlayersChange(count: PlayerCount): void
  keyboardPort: KeyboardPort
  onKeyboardPortChange(port: KeyboardPort): void
  turboHz: number
  onTurboHzChange(hz: number): void
}

/** 面板里展示的按钮（按操作频率排序） */
const LISTED_BUTTONS: JoypadButton[] = ['up', 'down', 'left', 'right', 'b', 'a', 'x', 'y', 'start', 'select']

type Listening = { button: JoypadButton; mode: 'replace' | 'add' }

const PRESET_LABELS: Record<Exclude<KeyboardPresetId, 'custom'>, string> = {
  wasd: '左手 WASD + J/K（默认）',
  arrows: '右手方向键 + Z/X',
}

/**
 * 按键说明 + 设置面板（v2 模型）。
 *
 * v2 的核心修正：键盘是"某个玩家的设备"，不是"玩家 2 的设备"。
 *   - 单人：键盘 + 手柄 1 都控制玩家 1
 *   - 双人：另一位玩家默认用手柄 2；"两人共用一块键盘"作为可选项保留但明确不推荐
 */
export function InputSettings(props: InputSettingsProps) {
  const {
    open,
    onClose,
    profile,
    onProfileChange,
    players,
    onPlayersChange,
    keyboardPort,
    onKeyboardPortChange,
    turboHz,
    onTurboHzChange,
  } = props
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
          ? bindKey(profile, event.code, listening.button)
          : addKey(profile, event.code, listening.button)
      onProfileChange(next)
      saveProfile(next)
      setListening(null)
    }
    globalThis.addEventListener('keydown', onKeyDown, { capture: true })
    return () => globalThis.removeEventListener('keydown', onKeyDown, { capture: true })
  }, [listening, onProfileChange, profile])

  if (!open) return null

  const sources = describePortSources({ players, keyboardPort })
  const keyboardOwner = players === 1 ? 1 : keyboardPort + 1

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
              aria-pressed={players === 1}
              onClick={() => onPlayersChange(1)}
            >
              单人
            </button>
            <button
              type="button"
              data-testid="players-2"
              aria-pressed={players === 2}
              onClick={() => onPlayersChange(2)}
            >
              双人
            </button>
          </div>
        </section>

        {players === 2 && (
          <section className="settings-row">
            <span>键盘归谁用</span>
            <div className="segmented" role="group" aria-label="键盘归属">
              <button
                type="button"
                data-testid="keyboard-port-0"
                aria-pressed={keyboardPort === 0}
                onClick={() => onKeyboardPortChange(0)}
              >
                玩家 1
              </button>
              <button
                type="button"
                data-testid="keyboard-port-1"
                aria-pressed={keyboardPort === 1}
                onClick={() => onKeyboardPortChange(1)}
              >
                玩家 2
              </button>
            </div>
          </section>
        )}

        <p className="note" data-testid="input-model-note">
          {players === 1
            ? '单人：键盘与手柄 1 都控制玩家 1，玩家 2 的按键不会生效。'
            : keyboardPort === 0
              ? '双人：玩家 1 用键盘（或手柄 1），玩家 2 用**手柄 2**。两人挤同一块键盘无法同时操作，不推荐互相让位。'
              : '双人：玩家 2 用键盘（或手柄 2），玩家 1 用**手柄 1**。'}{' '}
          当前输入来源：
          {sources.map((item) => `玩家 ${item.port + 1} = ${item.sources.join(' + ')}`).join('；')}。
        </p>

        <section className="settings-row">
          <span>键盘布局</span>
          <div className="segmented" role="group" aria-label="键盘布局">
            {(Object.keys(PRESET_LABELS) as Array<Exclude<KeyboardPresetId, 'custom'>>).map((preset) => (
              <button
                key={preset}
                type="button"
                data-testid={`preset-${preset}`}
                aria-pressed={profile.preset === preset}
                onClick={() => {
                  const next = applyPreset(preset)
                  onProfileChange(next)
                  saveProfile(next)
                }}
              >
                {PRESET_LABELS[preset]}
              </button>
            ))}
            <button type="button" aria-pressed={profile.preset === 'custom'} disabled>
              自定义
            </button>
          </div>
        </section>

        <section className="settings-port" data-testid={`keyboard-bindings`}>
          <h3>键盘（玩家 {keyboardOwner}）</h3>
          <ul className="bindings">
            {listBindings(profile)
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
                          data-testid={`unbind-${binding.button}-${code}`}
                          onClick={() => {
                            const next = unbindKey(profile, code)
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
                      data-testid={`rebind-${binding.button}`}
                      onClick={() => setListening({ button: binding.button, mode: 'replace' })}
                    >
                      {listening?.button === binding.button ? '请按键…' : '改键'}
                    </button>
                    <button
                      type="button"
                      data-testid={`addkey-${binding.button}`}
                      onClick={() => setListening({ button: binding.button, mode: 'add' })}
                    >
                      + 添加
                    </button>
                  </span>
                </li>
              ))}
          </ul>
          <p className="note">
            当前映射：
            <kbd>
              {KEYBOARD_PRESETS[profile.preset === 'custom' ? 'arrows' : profile.preset].ArrowUp
                ? '↑ ↓ ← →'
                : ''}
            </kbd>{' '}
            方向由布局决定；「+ 添加」可让同一按钮挂多个键（例如方向键与 WASD 同时可走）。
          </p>
          <button
            type="button"
            data-testid="input-settings-reset"
            onClick={() => {
              const next = applyPreset('wasd')
              onProfileChange(next)
              saveProfile(next)
            }}
          >
            恢复默认（左手 WASD + J/K）
          </button>
        </section>

        <section className="settings-row">
          <span>连发频率</span>
          <div className="segmented" role="group" aria-label="连发频率">
            {TURBO_HZ_OPTIONS.map((hz) => (
              <button
                key={hz}
                type="button"
                data-testid={`turbo-hz-${hz}`}
                aria-pressed={turboHz === hz}
                onClick={() => onTurboHzChange(hz)}
              >
                {hz} Hz
              </button>
            ))}
          </div>
        </section>
        <p className="note" data-testid="turbo-note">
          当前连发：{turboHz} Hz（{turboConfigFromHz(turboHz).onFrames} 帧按 /{' '}
          {turboConfigFromHz(turboHz).offFrames} 帧放）。频率越高触发越密；30Hz 相当于逐帧开火。
        </p>

        <section className="settings-port">
          <h3>手柄（免配置）</h3>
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
              </span>
            </li>
            <li>
              <span className="binding-name">连发（X = 射击连发 / Y = 跳跃连发）</span>
              <span className="binding-keys">
                <kbd>X</kbd>
                <kbd>Y</kbd>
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
          <p className="note">
            手柄按插入顺序分配：第一支 = 玩家 1，第二支 = 玩家 2。双人时请用两支手柄，而不是两个人挤一块键盘。
          </p>
          <p className="note">
            连发说明：NES 手柄没有连发键，这里用的是 libretro 的 X/Y 位（QuickNES 会把它当作 B/A 的自动连发，
            适合《魂斗罗》按住不放持续射击）。
          </p>
        </section>
      </div>
    </div>
  )
}

/** 供 HUD/说明复用：把当前 profile 里某个按钮的键位串成可读文本 */
export function describeBinding(profile: InputProfile, button: JoypadButton): string {
  const codes = Object.entries(profile.keyboard)
    .filter(([, bound]) => bound === button)
    .map(([code]) => keyLabel(code))
  return codes.length > 0 ? codes.join(' / ') : '未绑定'
}

export const bitsForTest = bitsForProfile
