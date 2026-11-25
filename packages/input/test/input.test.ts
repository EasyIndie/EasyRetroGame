import { describe, expect, it } from 'vitest'
import { decodeBits, encodeButtons } from '../src/index.ts'
import type { JoypadButton } from '../src/index.ts'

describe('input', () => {
  it('位序与 RetroArch 一致：B=bit0, Select=bit2, Start=bit3, Up=bit4', () => {
    expect(encodeButtons(['b'])).toBe(0b0000_0000_0001)
    expect(encodeButtons(['select'])).toBe(0b0000_0000_0100)
    expect(encodeButtons(['start'])).toBe(0b0000_0000_1000)
    expect(encodeButtons(['up'])).toBe(0b0000_0001_0000)
    expect(encodeButtons(['a'])).toBe(0b0000_0001_0000_0000)
  })

  it('编码解码可往返', () => {
    const pressed: JoypadButton[] = ['start', 'a', 'right']
    expect(decodeBits(encodeButtons(pressed)).sort()).toEqual([...pressed].sort())
  })

  it('未按键为零', () => {
    expect(encodeButtons([])).toBe(0)
    expect(decodeBits(0)).toEqual([])
  })
})
