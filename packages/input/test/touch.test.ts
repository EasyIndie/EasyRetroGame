import { describe, expect, it } from 'vitest'
import { createTouchState } from '../src/touch.ts'
import { JOYPAD_BUTTONS } from '../src/profile.ts'
import { resolveInput } from '../src/config.ts'

/** 触屏输入状态机：手机用户能不能玩，全看这一层对不对 */
describe('触屏输入', () => {
  const bit = (button: (typeof JOYPAD_BUTTONS)[number]): number => 1 << JOYPAD_BUTTONS.indexOf(button)

  it('按下就生效，抬起就失效', () => {
    const touch = createTouchState()
    touch.set('a', true)
    expect(touch.bits()).toBe(bit('a'))
    touch.bits() // 采样一次，模拟内核读过
    touch.set('a', false)
    expect(touch.bits()).toBe(0)
  })

  it('支持多点同时按（D-pad + 跳）', () => {
    const touch = createTouchState()
    touch.set('right', true)
    touch.set('a', true)
    expect(touch.bits()).toBe(bit('right') | bit('a'))
  })

  it('极短轻点不会丢：抬起后仍交付一帧（且只交付一帧）', () => {
    const touch = createTouchState()
    touch.set('start', true)
    touch.set('start', false) // 同一帧内按下又抬起
    expect(touch.bits()).toBe(bit('start')) // 第一次采样拿到
    expect(touch.bits()).toBe(0) // 第二次不再重复
  })

  it('按住不放不会被"粘性"影响（每帧都生效）', () => {
    const touch = createTouchState()
    touch.set('up', true)
    expect(touch.bits()).toBe(bit('up'))
    expect(touch.bits()).toBe(bit('up'))
    expect(touch.bits()).toBe(bit('up'))
  })

  it('清空会释放所有按键（切到设置面板时用）', () => {
    const touch = createTouchState()
    touch.set('left', true)
    touch.clear()
    expect(touch.bits()).toBe(0)
    expect(touch.pressed()).toEqual([])
  })

  it('pressed() 反映当前按住（UI 高亮用）', () => {
    const touch = createTouchState()
    touch.set('b', true)
    touch.set('down', true)
    expect(new Set(touch.pressed())).toEqual(new Set(['b', 'down']))
    touch.set('b', false)
    expect(touch.pressed()).toEqual(['down'])
  })
})

describe('触屏与键盘/手柄合流', () => {
  const bit = (button: (typeof JOYPAD_BUTTONS)[number]): number => 1 << JOYPAD_BUTTONS.indexOf(button)

  it('单人：触屏直接控制 P1', () => {
    const [port0, port1] = resolveInput({
      keyboard: 0,
      gamepads: [0, 0],
      touch: bit('right'),
      players: 1,
      keyboardPort: 0,
    })
    expect(port0).toBe(bit('right'))
    expect(port1).toBe(0)
  })

  it('双人：触屏跟随键盘归属的端口（另一个玩家用手柄）', () => {
    const [port0, port1] = resolveInput({
      keyboard: 0,
      gamepads: [0, 0],
      touch: bit('a'),
      players: 2,
      keyboardPort: 1,
    })
    expect(port0).toBe(0)
    expect(port1).toBe(bit('a'))
  })

  it('触屏和键盘同时按时取并集（外接键盘的平板）', () => {
    const [port0] = resolveInput({
      keyboard: bit('left'),
      gamepads: [0, 0],
      touch: bit('a'),
      players: 1,
      keyboardPort: 0,
    })
    expect(port0).toBe(bit('left') | bit('a'))
  })
})
