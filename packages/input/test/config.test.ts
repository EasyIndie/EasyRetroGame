import { describe, expect, it } from 'vitest'
import {
  DEFAULT_PROFILE,
  PLAYERS_STORAGE_KEY,
  PRESETS,
  PROFILE_STORAGE_KEY,
  addKey,
  bitsForPort,
  detectPreset,
  loadPlayerCount,
  bindKey,
  encodeButtons,
  findConflicts,
  isValidProfile,
  keyLabel,
  listBindings,
  loadProfile,
  resetProfile,
  resolveInput,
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

describe('input config · 玩家数与端口', () => {
  it('单人模式完全忽略 port1（修复 WASD/JK 误控玩家 2 的 bug）', () => {
    const [port0, port1] = resolveInput({
      keyboard: [encodeButtons(['right']), encodeButtons(['up', 'b'])],
      gamepads: [0, encodeButtons(['start'])],
      localPlayers: 1,
    })
    expect(port0).toBe(encodeButtons(['right']))
    expect(port1).toBe(0)
  })

  it('双人模式合并键盘与同端口手柄', () => {
    const [port0, port1] = resolveInput({
      keyboard: [encodeButtons(['right']), encodeButtons(['left'])],
      gamepads: [encodeButtons(['a']), encodeButtons(['b'])],
      localPlayers: 2,
    })
    expect(port0).toBe(encodeButtons(['right', 'a']))
    expect(port1).toBe(encodeButtons(['left', 'b']))
  })
})

describe('input config · 绑定与冲突', () => {
  it('同一按钮改键后旧键失效（一对一）', () => {
    const profile = bindKey(DEFAULT_PROFILE, 0, 'KeyM', 'b')
    expect(profile.port0.KeyM).toBe('b')
    expect(profile.port0.KeyZ).toBeUndefined()
    expect(DEFAULT_PROFILE.port0.KeyZ).toBe('b') // 原对象不变
  })

  it('unbindKey 只删除指定键', () => {
    const profile = unbindKey(DEFAULT_PROFILE, 1, 'KeyJ')
    expect(profile.port1.KeyJ).toBeUndefined()
    expect(profile.port1.KeyK).toBe('a')
  })

  it('跨端口同键能被检出（本地双人时提示用户）', () => {
    const profile = bindKey(DEFAULT_PROFILE, 1, 'KeyZ', 'b')
    const conflicts = findConflicts(profile)
    expect(conflicts).toHaveLength(1)
    expect(conflicts[0]).toMatchObject({ code: 'KeyZ', ports: [0, 1] })
  })

  it('listBindings 按固定按钮顺序返回，便于 UI 稳定渲染', () => {
    const bindings = listBindings(DEFAULT_PROFILE, 0)
    const start = bindings.find((item) => item.button === 'start')
    expect(start?.codes).toEqual(['Enter'])
    expect(bindings[0]?.button).toBe('b')
  })

  it('键码展示名可读', () => {
    expect(keyLabel('ArrowUp')).toBe('↑')
    expect(keyLabel('KeyZ')).toBe('Z')
    expect(keyLabel('ShiftRight')).toBe('右 Shift')
    expect(keyLabel('F5')).toBe('F5')
  })
})

describe('input config · 持久化', () => {
  it('保存后可读回同一份配置', () => {
    const storage = memoryStorage()
    const profile = bindKey(DEFAULT_PROFILE, 0, 'KeyM', 'b')
    saveProfile(profile, storage)
    expect(loadProfile(storage)).toEqual(profile)
  })

  it('配置损坏时回退默认值而不是抛错', () => {
    expect(loadProfile(memoryStorage({ [PROFILE_STORAGE_KEY]: '{oops' }))).toEqual(DEFAULT_PROFILE)
    expect(
      loadProfile(memoryStorage({ [PROFILE_STORAGE_KEY]: '{"port0":{"KeyZ":"not-a-button"}}' })),
    ).toEqual(DEFAULT_PROFILE)
  })

  it('没有存储时用默认配置', () => {
    expect(loadProfile(memoryStorage())).toEqual(DEFAULT_PROFILE)
    expect(resetProfile()).toEqual(DEFAULT_PROFILE)
  })

  it('isValidProfile 校验结构', () => {
    expect(isValidProfile(DEFAULT_PROFILE)).toBe(true)
    expect(isValidProfile({ name: 'x', port0: {}, port1: {} })).toBe(true)
    expect(isValidProfile({ name: 'x', port0: { KeyZ: 'nope' }, port1: {} })).toBe(false)
  })
})

describe('input config · 预设与多键', () => {
  it('addKey 追加而不影响同按钮的其它键（方向键 + WASD 同时可用）', () => {
    const profile = addKey(DEFAULT_PROFILE, 0, 'KeyW', 'up')
    expect(profile.port0.KeyW).toBe('up')
    expect(profile.port0.ArrowUp).toBe('up')
    expect(bitsForPort(profile, 0, ['KeyW'])).toBe(encodeButtons(['up']))
  })

  it('默认配置被识别为 mainstream 预设', () => {
    expect(detectPreset(DEFAULT_PROFILE)).toBe('mainstream')
    expect(detectPreset(PRESETS.leftHand)).toBe('leftHand')
  })

  it('改过任意一键后变为自定义', () => {
    expect(detectPreset(addKey(DEFAULT_PROFILE, 0, 'KeyM', 'b'))).toBe('custom')
  })

  it('玩家数持久化，损坏值回退 1', () => {
    const storage = memoryStorage()
    savePlayerCount(2, storage)
    expect(loadPlayerCount(storage)).toBe(2)
    expect(loadPlayerCount(memoryStorage({ [PLAYERS_STORAGE_KEY]: 'oops' }))).toBe(1)
  })
})
