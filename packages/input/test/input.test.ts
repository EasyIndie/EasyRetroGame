import { describe, expect, it } from 'vitest'
import type { JOYPAD_BUTTONS } from '../src/index.ts'
import {
  DEFAULT_PROFILE,
  KeyboardState,
  decodeBits,
  encodeButtons,
  rebind,
  attachKeyboard,
  bitsFromCodes,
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
    const pressed: (typeof JOYPAD_BUTTONS)[number][] = ['start', 'a', 'right']
    expect(decodeBits(encodeButtons(pressed)).sort()).toEqual([...pressed].sort())
  })

  it('未按键为零', () => {
    expect(encodeButtons([])).toBe(0)
    expect(decodeBits(0)).toEqual([])
  })
})

describe('input · 键盘', () => {
  it('方向键与 Z/X 映射到正确的按钮', () => {
    const codes = ['ArrowRight', 'KeyZ']
    expect(bitsFromCodes(DEFAULT_PROFILE.port0, codes)).toBe(encodeButtons(['right', 'b']))
  })

  it('两个端口互不干扰（同一台机器本地双人）', () => {
    const state = new KeyboardState(DEFAULT_PROFILE)
    state.down('ArrowLeft')
    state.down('KeyD') // port1 的 right
    expect(state.bits(0)).toBe(encodeButtons(['left']))
    expect(state.bits(1)).toBe(encodeButtons(['right']))
  })

  it('松开后清除；blur/reset 清空全部（避免切窗口后角色一直走）', () => {
    const state = new KeyboardState(DEFAULT_PROFILE)
    state.down('ArrowUp')
    state.up('ArrowUp')
    expect(state.bits(0)).toBe(0)

    state.down('ArrowUp')
    state.reset()
    expect(state.bits(0)).toBe(0)
  })

  it('未绑定的键不会被 preventDefault（不影响页面快捷键）', () => {
    const state = new KeyboardState(DEFAULT_PROFILE)
    expect(state.down('KeyQ')).toBe(false)
    expect(state.down('KeyZ')).toBe(true)
  })

  it('改键后立即生效，且不改动原 profile', () => {
    const rebound = rebind(DEFAULT_PROFILE, 0, 'KeyQ', 'b')
    expect(bitsFromCodes(rebound.port0, ['KeyQ'])).toBe(encodeButtons(['b']))
    expect(DEFAULT_PROFILE.port0.KeyQ).toBeUndefined()
  })

  it('attachKeyboard 绑定/解绑干净', () => {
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

    fire('keydown', { code: 'KeyZ', repeat: false, preventDefault() {} })
    expect(state.bits(0)).toBe(encodeButtons(['b']))

    fire('keyup', { code: 'KeyZ' })
    expect(state.bits(0)).toBe(0)

    detach()
    expect([...(listeners.get('keydown') ?? [])]).toHaveLength(0)
  })
})
