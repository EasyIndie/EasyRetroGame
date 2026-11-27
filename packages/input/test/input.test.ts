import { describe, expect, it } from 'vitest'
import {
  DEFAULT_PROFILE,
  KEYBOARD_PRESETS,
  KeyboardState,
  attachKeyboard,
  bitsForProfile,
  decodeBits,
  encodeButtons,
} from '../src/index.ts'

describe('input · 位编码', () => {
  it('位序与 RetroArch 一致：B=bit0, Select=bit2, Start=bit3, Up=bit4, A=bit8', () => {
    expect(encodeButtons(['b'])).toBe(0b1)
    expect(encodeButtons(['select'])).toBe(0b100)
    expect(encodeButtons(['start'])).toBe(0b1000)
    expect(encodeButtons(['up'])).toBe(0b1_0000)
    expect(encodeButtons(['a'])).toBe(0b1_0000_0000)
  })

  it('编码解码可往返', () => {
    const pressed = ['start', 'a', 'right'] as const
    expect(decodeBits(encodeButtons(pressed)).sort()).toEqual([...pressed].sort())
  })

  it('未按键为零', () => {
    expect(encodeButtons([])).toBe(0)
    expect(decodeBits(0)).toEqual([])
  })
})

describe('input · 键盘布局', () => {
  it('默认（wasd）左手移动 + 右手 J/K', () => {
    expect(DEFAULT_PROFILE.preset).toBe('wasd')
    expect(bitsForProfile(DEFAULT_PROFILE, ['KeyD', 'KeyJ'])).toBe(encodeButtons(['right', 'b']))
  })

  it('arrows 预设用右手方向键 + Z/X', () => {
    const arrows = { version: 2 as const, preset: 'arrows' as const, keyboard: KEYBOARD_PRESETS.arrows }
    expect(bitsForProfile(arrows, ['ArrowRight', 'KeyZ'])).toBe(encodeButtons(['right', 'b']))
  })

  it('状态机：按下/松开/清空', () => {
    const state = new KeyboardState(DEFAULT_PROFILE)
    state.down('KeyW')
    expect(state.bits()).toBe(encodeButtons(['up']))
    state.up('KeyW')
    expect(state.bits()).toBe(0)
    state.down('KeyK')
    state.reset()
    expect(state.bits()).toBe(0)
  })

  it('未绑定的键不拦截浏览器默认行为', () => {
    const state = new KeyboardState(DEFAULT_PROFILE)
    expect(state.down('KeyQ')).toBe(false)
    expect(state.down('KeyJ')).toBe(true)
  })

  it('attachKeyboard 绑定/解绑干净，blur 清空按键', () => {
    const listeners = new Map<string, Set<(event: never) => void>>()
    const target = {
      addEventListener(type: string, listener: (event: never) => void) {
        if (!listeners.has(type)) listeners.set(type, new Set())
        listeners.get(type)!.add(listener)
      },
      removeEventListener(type: string, listener: (event: never) => void) {
        listeners.get(type)?.delete(listener)
      },
    }
    const state = new KeyboardState(DEFAULT_PROFILE)
    const detach = attachKeyboard(state, target)
    const fire = (type: string, event: unknown) => {
      for (const listener of listeners.get(type) ?? []) listener(event as never)
    }

    fire('keydown', { code: 'KeyJ', repeat: false, preventDefault() {} })
    expect(state.bits()).toBe(encodeButtons(['b']))
    fire('keyup', { code: 'KeyJ' })
    expect(state.bits()).toBe(0)

    fire('keydown', { code: 'KeyA', repeat: false, preventDefault() {} })
    fire('blur', {})
    expect(state.bits()).toBe(0)

    detach()
    expect([...(listeners.get('keydown') ?? [])]).toHaveLength(0)
  })

  it('attachKeyboard 的 enabled 为 false 时不接管按键（设置面板改键时用）', () => {
    const listeners = new Map<string, Set<(event: never) => void>>()
    const target = {
      addEventListener(type: string, listener: (event: never) => void) {
        if (!listeners.has(type)) listeners.set(type, new Set())
        listeners.get(type)!.add(listener)
      },
      removeEventListener(type: string, listener: (event: never) => void) {
        listeners.get(type)?.delete(listener)
      },
    }
    let enabled = false
    const state = new KeyboardState(DEFAULT_PROFILE)
    attachKeyboard(state, target, { enabled: () => enabled })
    const fire = (type: string, event: unknown) => {
      for (const listener of listeners.get(type) ?? []) listener(event as never)
    }

    let prevented = false
    fire('keydown', {
      code: 'KeyJ',
      repeat: false,
      preventDefault() {
        prevented = true
      },
    })
    // 设置面板打开：既不记录按键，也不 preventDefault（否则输入框收不到键）
    expect(state.bits()).toBe(0)
    expect(prevented).toBe(false)

    enabled = true
    fire('keydown', { code: 'KeyJ', repeat: false, preventDefault() {} })
    expect(state.bits()).toBe(encodeButtons(['b']))
  })
})

describe('input · 极短按键不会丢', () => {
  it('按下后立刻抬起，仍会生效一帧（之后保持松开）', () => {
    const state = new KeyboardState(DEFAULT_PROFILE)
    state.down('KeyI')
    state.up('KeyI')
    // 第一次采样：这一帧必须看到按下
    expect(state.bits()).toBe(encodeButtons(['start']))
    // 之后立刻恢复松开，不能粘键
    expect(state.bits()).toBe(0)
    expect(state.bits()).toBe(0)
  })

  it('正常按住时不会被粘性逻辑影响', () => {
    const state = new KeyboardState(DEFAULT_PROFILE)
    state.down('KeyJ')
    expect(state.bits()).toBe(encodeButtons(['b']))
    expect(state.bits()).toBe(encodeButtons(['b']))
    state.up('KeyJ')
    expect(state.bits()).toBe(0)
  })

  it('reset 会清掉粘性状态（失焦时不残留按键）', () => {
    const state = new KeyboardState(DEFAULT_PROFILE)
    state.down('KeyJ')
    state.up('KeyJ')
    state.reset()
    expect(state.bits()).toBe(0)
  })
})
