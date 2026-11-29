import { useEffect, useState } from 'react'
import {
  type InputProfile,
  type JoypadButton,
  type KeyboardPort,
  type KeyboardPresetId,
  type PlayerCount,
  BUTTON_DISPLAY_ORDER,
  BUTTON_LABELS,
  KEYBOARD_PRESETS,
  TURBO_HZ_OPTIONS,
  addKey,
  applyPreset,
  bindKey,
  describePortSources,
  keyLabel,
  listBindings,
  saveProfile,
  turboConfigFromHz,
  unbindKey,
} from '@erg/input'
import { setDevMode } from '../dev/devmode.ts'
import { useDevMode } from '../dev/useDevMode.ts'
import { KeyboardMap } from '../ui/KeyboardMap.tsx'
import { KeyHints } from '../ui/KeyHints.tsx'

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
  /**
   * 是否处于联机对局。
   * 联机时"键盘归哪个玩家"没有意义（键盘就是你自己的输入设备），
   * 所以隐藏该选项并说明 —— 否则用户会以为自己改的设置没生效。
   */
  netplay?: boolean
}

const LISTED_BUTTONS: JoypadButton[] = [...BUTTON_DISPLAY_ORDER]

type Listening = { button: JoypadButton; mode: 'replace' | 'add' }

const PRESET_LABELS: Record<Exclude<KeyboardPresetId, 'custom'>, string> = {
  wasd: '左手 WASD',
  arrows: '右手方向键',
}

/**
 * 按键说明 + 设置面板。
 *
 * 结构：对局（人数 / 键盘归属） → 键盘布局 → 逐键绑定 → 连发 → 手柄 → 脚注
 * 交互：点「改键」进入监听态，按下即生效（Esc 取消）；「+ 添加」可给同一按钮挂多个键。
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
    netplay = false,
  } = props
  const dev = useDevMode()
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
  const turbo = turboConfigFromHz(turboHz)

  return (
    <div className="sheet" role="dialog" aria-modal="true" aria-label="按键设置" data-testid="input-settings">
      <div className="sheet-body">
        <header className="sheet-head">
          <h2>按键说明与设置</h2>
          <button type="button" onClick={onClose} data-testid="input-settings-close">
            关闭
          </button>
        </header>

        <div className="sheet-content">
          {/* 对局 */}
          <section className="settings-section">
            <h3>对局</h3>
            <div className="settings-row">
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
            </div>

            {players === 2 && !netplay && (
              <div className="settings-row">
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
              </div>
            )}

            <p className="note" data-testid="input-model-note">
              {netplay
                ? '联机：键盘始终控制你自己（对方用他的设备）。这里只影响单人对局。'
                : players === 1
                  ? '单人：键盘与手柄 1 都控制玩家 1，玩家 2 的按键不会生效。'
                  : keyboardPort === 0
                    ? '双人：玩家 1 用键盘（或手柄 1），玩家 2 用手柄 2。两人挤同一块键盘无法同时操作。'
                    : '双人：玩家 2 用键盘（或手柄 2），玩家 1 用手柄 1。'}{' '}
              当前输入来源：
              {sources.map((item) => `玩家 ${item.port + 1} = ${item.sources.join(' + ')}`).join('；')}。
            </p>
          </section>

          {/* 键盘布局 */}
          <section className="settings-section">
            <h3>键盘布局</h3>
            <div className="settings-row">
              <span>预设</span>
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
            </div>
            <p className="note">
              当前：{profile.preset === 'custom' ? '自定义键位' : PRESET_LABELS[profile.preset]}（玩家{' '}
              {keyboardOwner}
              ）。点「+ 添加」可以让同一个按钮挂多个键，例如方向键与 WASD 同时移动。
            </p>
          </section>

          {/* 键位图：先看图，再改键（比"上=W 下=S"的列表直观；窄屏下由 CSS 隐藏） */}
          <section className="settings-section" data-section="keymap">
            <h3>当前键位</h3>
            <KeyboardMap profile={profile} />
            {/* 窄屏替代方案：一张卡片一句话看完所有键位（键盘图在 390px 下看不清） */}
            <div className="kb-summary" data-testid="key-summary">
              <KeyHints profile={profile} />
            </div>
          </section>

          {/* 逐键绑定 */}
          <section className="settings-section">
            <h3>逐键修改</h3>
            <ul className="bindings" data-testid="keyboard-bindings">
              {listBindings(profile)
                .filter((binding) => LISTED_BUTTONS.includes(binding.button))
                .sort(
                  (left, right) => LISTED_BUTTONS.indexOf(left.button) - LISTED_BUTTONS.indexOf(right.button),
                )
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
                            title="点击移除该键"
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
          </section>

          {/* 连发 */}
          <section className="settings-section">
            <h3>连发</h3>
            <div className="settings-row">
              <span>频率</span>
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
            </div>
            <p className="note" data-testid="turbo-note">
              当前 {turboHz} Hz（{turbo.onFrames} 帧按 / {turbo.offFrames} 帧放）。频率越高触发越密；30Hz
              相当于逐帧开火。注意：同时按住普通射击键与连发键时， 普通键会覆盖脉冲（与实体手柄一致）。
            </p>
          </section>

          {/* 手柄：一行一个功能，避免"A B Y X"糊在一起看不出对应关系 */}
          <section className="settings-section">
            <h3>手柄（免配置）</h3>
            <ul className="bindings" data-testid="gamepad-map">
              <li>
                <span className="binding-name">方向</span>
                <span className="binding-keys">
                  <kbd>十字键</kbd>
                  <em>或</em>
                  <kbd>左摇杆</kbd>
                </span>
              </li>
              <li>
                <span className="binding-name">射击</span>
                <span className="binding-keys">
                  <kbd>B</kbd>
                  <em>或</em>
                  <kbd>X</kbd>
                </span>
              </li>
              <li>
                <span className="binding-name">跳跃</span>
                <span className="binding-keys">
                  <kbd>A</kbd>
                  <em>或</em>
                  <kbd>Y</kbd>
                </span>
              </li>
              <li>
                <span className="binding-name">连射</span>
                <span className="binding-keys">
                  <kbd>X</kbd>
                  <em>（按住即连发）</em>
                </span>
              </li>
              <li>
                <span className="binding-name">开始</span>
                <span className="binding-keys">
                  <kbd>Start</kbd>
                </span>
              </li>
              <li>
                <span className="binding-name">选择</span>
                <span className="binding-keys">
                  <kbd>Back</kbd>
                </span>
              </li>
            </ul>
            <p className="note">双人请用两支手柄（同一块键盘只归一位玩家）。</p>
          </section>
        </div>

        <footer className="sheet-foot">
          <span className="note">设置自动保存在本机</span>
          <button
            type="button"
            className="dev-switch"
            role="switch"
            aria-checked={dev}
            onClick={() => setDevMode(!dev)}
            data-testid="dev-mode-toggle-settings"
          >
            <span className="dev-switch-track" aria-hidden="true">
              <span className="dev-switch-knob" />
            </span>
            开发者模式
          </button>
          <button
            type="button"
            data-testid="input-settings-reset"
            onClick={() => {
              const next = applyPreset('wasd')
              onProfileChange(next)
              saveProfile(next)
            }}
          >
            恢复默认（左手 WASD）
          </button>
        </footer>
      </div>
    </div>
  )
}

/** 供 HUD/说明复用：把当前 profile 里某个按钮的键位串成可读文本 */
export function describeBinding(profile: InputProfile, button: JoypadButton): string {
  const codes = Object.entries(profile.keyboard)
    .filter(([, bound]) => bound === button)
    .map(([code]) => keyLabel(code))
  return codes.length > 0 ? codes.join('/') : '未绑定'
}

export const KEYBOARD_PRESET_KEYS = KEYBOARD_PRESETS
