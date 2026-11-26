import { describe, expect, it } from 'vitest'
import { encodeButtons } from '../src/profile.ts'
import { type GamepadLike, gamepadBits, pollGamepads } from '../src/gamepad.ts'

function makePad(index: number, pressedIndexes: number[], axes: number[] = [0, 0]): GamepadLike {
  const buttons = Array.from({ length: 17 }, (_, i) => ({
    pressed: pressedIndexes.includes(i),
    value: pressedIndexes.includes(i) ? 1 : 0,
  }))
  return { index, id: `pad-${index}`, connected: true, buttons, axes }
}

describe('input · 手柄', () => {
  it('标准映射：A(0)=跳跃, B(1)=射击, X(2)/Y(3)=连发, Start(9), 十字键 12-15', () => {
    expect(gamepadBits(makePad(0, [0]))).toBe(encodeButtons(['a']))
    expect(gamepadBits(makePad(0, [1]))).toBe(encodeButtons(['b']))
    expect(gamepadBits(makePad(0, [2]))).toBe(encodeButtons(['x']))
    expect(gamepadBits(makePad(0, [3]))).toBe(encodeButtons(['y']))
    expect(gamepadBits(makePad(0, [9]))).toBe(encodeButtons(['start']))
    expect(gamepadBits(makePad(0, [12]))).toBe(encodeButtons(['up']))
    expect(gamepadBits(makePad(0, [14, 1]))).toBe(encodeButtons(['left', 'b']))
  })

  it('左摇杆超过死区才生效', () => {
    expect(gamepadBits(makePad(0, [], [-0.4, 0]))).toBe(0)
    expect(gamepadBits(makePad(0, [], [-0.9, 0]))).toBe(encodeButtons(['left']))
    expect(gamepadBits(makePad(0, [], [0, 0.8]))).toBe(encodeButtons(['down']))
  })

  it('前两个手柄分别对应 port0/port1，顺序按 index', () => {
    const pads = [makePad(1, [1]), makePad(0, [0])]
    const [port0, port1] = pollGamepads(() => pads)
    expect(port0).toBe(encodeButtons(['a']))
    expect(port1).toBe(encodeButtons(['b']))
  })

  it('未连接的手柄被忽略，不足两个时另一个为 0', () => {
    const pads = [makePad(0, [9]), { ...makePad(1, [1]), connected: false }]
    const [port0, port1] = pollGamepads(() => pads)
    expect(port0).toBe(encodeButtons(['start']))
    expect(port1).toBe(0)
  })
})
