import { describe, expect, it } from 'vitest'
import {
  DEFAULT_PROFILE,
  KEYBOARD_PRESETS,
  PLAYERS_STORAGE_KEY,
  PROFILE_STORAGE_KEY,
  addKey,
  applyPreset,
  bindKey,
  bitsForProfile,
  describePortSources,
  encodeButtons,
  isValidProfile,
  keyLabel,
  listBindings,
  loadKeyboardPort,
  loadPlayerCount,
  loadProfile,
  migrateProfile,
  resolveInput,
  saveKeyboardPort,
  savePlayerCount,
  saveProfile,
  unbindKey,
} from '../src/index.ts'

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial))
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    dump: () => Object.fromEntries(data),
  }
}

describe('input config · 谁用键盘', () => {
  it('单人：键盘与手柄 1 合并到 port0，port1 恒为 0（修复 WASD/JK 误控玩家 2）', () => {
    const [port0, port1] = resolveInput({
      keyboard: encodeButtons(['right']),
      gamepads: [encodeButtons(['a']), encodeButtons(['start'])],
      players: 1,
      keyboardPort: 0,
    })
    expect(port0).toBe(encodeButtons(['right', 'a']))
    expect(port1).toBe(0)
  })

  it('双人 + 键盘归玩家 1：玩家 2 只有手柄', () => {
    const [port0, port1] = resolveInput({
      keyboard: encodeButtons(['right']),
      gamepads: [0, encodeButtons(['left'])],
      players: 2,
      keyboardPort: 0,
    })
    expect(port0).toBe(encodeButtons(['right']))
    expect(port1).toBe(encodeButtons(['left']))
  })

  it('双人 + 键盘归玩家 2：玩家 1 只有手柄', () => {
    const [port0, port1] = resolveInput({
      keyboard: encodeButtons(['right']),
      gamepads: [encodeButtons(['b']), 0],
      players: 2,
      keyboardPort: 1,
    })
    expect(port0).toBe(encodeButtons(['b']))
    expect(port1).toBe(encodeButtons(['right']))
  })

  it('describePortSources 说明每个端口由谁控制', () => {
    expect(describePortSources({ players: 1, keyboardPort: 0 })).toEqual([
      { port: 0, sources: ['键盘', '手柄 1'] },
    ])
    expect(describePortSources({ players: 2, keyboardPort: 1 })).toEqual([
      { port: 0, sources: ['手柄 1'] },
      { port: 1, sources: ['键盘', '手柄 2'] },
    ])
  })
})

describe('input config · 绑定', () => {
  it('bindKey 替换同按钮的旧键（一对一）', () => {
    const profile = bindKey(DEFAULT_PROFILE, 'KeyM', 'b')
    expect(profile.keyboard.KeyM).toBe('b')
    expect(profile.keyboard.KeyJ).toBeUndefined()
    expect(profile.preset).toBe('custom')
    expect(DEFAULT_PROFILE.keyboard.KeyJ).toBe('b') // 原对象不变
  })

  it('addKey 追加多键（WASD 与方向键同时可走）', () => {
    const profile = addKey(DEFAULT_PROFILE, 'ArrowUp', 'up')
    expect(profile.keyboard.ArrowUp).toBe('up')
    expect(profile.keyboard.KeyW).toBe('up')
    expect(bitsForProfile(profile, ['ArrowUp'])).toBe(encodeButtons(['up']))
  })

  it('unbindKey 只删除指定键', () => {
    const profile = unbindKey(DEFAULT_PROFILE, 'KeyJ')
    expect(profile.keyboard.KeyJ).toBeUndefined()
    expect(profile.keyboard.KeyK).toBe('a')
  })

  it('listBindings 按固定按钮顺序返回，便于 UI 稳定渲染', () => {
    const bindings = listBindings(DEFAULT_PROFILE)
    expect(bindings[0]?.button).toBe('b')
    expect(bindings.find((item) => item.button === 'start')?.codes).toEqual(['KeyI'])
  })

  it('预设可切换（默认 wasd，可切到 arrows）', () => {
    expect(DEFAULT_PROFILE.preset).toBe('wasd')
    expect(DEFAULT_PROFILE.keyboard).toEqual(KEYBOARD_PRESETS.wasd)
    const arrows = applyPreset('arrows')
    expect(arrows.preset).toBe('arrows')
    expect(arrows.keyboard).toEqual(KEYBOARD_PRESETS.arrows)
  })

  it('键码展示名可读', () => {
    expect(keyLabel('ArrowUp')).toBe('↑')
    expect(keyLabel('KeyZ')).toBe('Z')
    expect(keyLabel('ShiftRight')).toBe('右 Shift')
    expect(keyLabel('F5')).toBe('F5')
  })
})

describe('input config · 持久化与迁移', () => {
  it('保存后可读回同一份配置', () => {
    const storage = memoryStorage()
    const profile = bindKey(DEFAULT_PROFILE, 'KeyM', 'b')
    saveProfile(profile, storage)
    expect(loadProfile(storage)).toEqual(profile)
  })

  it('配置损坏时回退默认值而不是抛错', () => {
    expect(loadProfile(memoryStorage({ [PROFILE_STORAGE_KEY]: '{oops' }))).toEqual(DEFAULT_PROFILE)
    expect(
      loadProfile(
        memoryStorage({
          [PROFILE_STORAGE_KEY]: '{"version":2,"preset":"custom","keyboard":{"KeyZ":"nope"}}',
        }),
      ),
    ).toEqual(DEFAULT_PROFILE)
  })

  it('v1 旧配置迁移：只取 port0 作为键盘（旧 port1 属于设计错误，丢弃）', () => {
    const legacy = {
      name: 'default',
      port0: { ArrowUp: 'up', KeyZ: 'b' },
      port1: { KeyW: 'up', KeyJ: 'b' },
    }
    const migrated = migrateProfile(legacy)
    expect(migrated.version).toBe(2)
    expect(migrated.keyboard).toEqual({ ArrowUp: 'up', KeyZ: 'b' })
    expect(migrated.keyboard).not.toHaveProperty('KeyW')
  })

  it('v1 配置若等于 wasd 预设则识别为 wasd', () => {
    const migrated = migrateProfile({ port0: KEYBOARD_PRESETS.wasd, port1: {} })
    expect(migrated.preset).toBe('wasd')
  })

  it('玩家数/键盘归属持久化，损坏值回退默认', () => {
    const storage = memoryStorage()
    savePlayerCount(2, storage)
    saveKeyboardPort(1, storage)
    expect(loadPlayerCount(storage)).toBe(2)
    expect(loadKeyboardPort(storage)).toBe(1)
    expect(loadPlayerCount(memoryStorage({ [PLAYERS_STORAGE_KEY]: 'oops' }))).toBe(1)
    expect(loadKeyboardPort(memoryStorage({}))).toBe(0)
  })

  it('isValidProfile 校验结构与版本', () => {
    expect(isValidProfile(DEFAULT_PROFILE)).toBe(true)
    expect(isValidProfile({ version: 1, preset: 'arrows', keyboard: {} })).toBe(false)
    expect(isValidProfile({ version: 2, preset: 'arrows', keyboard: { KeyZ: 'nope' } })).toBe(false)
  })
})

describe('input config · 连发键位', () => {
  it('默认（左手）布局包含连发射击与连发跳跃（libretro X/Y 位）', () => {
    const bits = bitsForProfile(DEFAULT_PROFILE, ['KeyL'])
    expect(bits).toBe(encodeButtons(['x']))
    expect(bitsForProfile(DEFAULT_PROFILE, ['Semicolon'])).toBe(encodeButtons(['y']))
  })

  it('右手布局用 C/V 作为连发键', () => {
    const arrows = applyPreset('arrows')
    expect(bitsForProfile(arrows, ['KeyC'])).toBe(encodeButtons(['x']))
    expect(bitsForProfile(arrows, ['KeyV'])).toBe(encodeButtons(['y']))
  })

  it('普通键与连发键是不同位，可同时按下', () => {
    const bits = bitsForProfile(DEFAULT_PROFILE, ['KeyJ', 'KeyL'])
    expect(bits).toBe(encodeButtons(['b', 'x']))
  })

  it('列表里能看到连发按钮的绑定，供 UI 展示', () => {
    const bindings = listBindings(DEFAULT_PROFILE)
    expect(bindings.find((item) => item.button === 'x')?.codes).toEqual(['KeyL'])
    expect(bindings.find((item) => item.button === 'y')?.codes).toEqual(['Semicolon'])
  })
})
