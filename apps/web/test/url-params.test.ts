import { describe, expect, it } from 'vitest'
import { normalizeRoomCode, normalizeSha1, readUrlParams } from '../src/app/url-params.ts'
import { displayName } from '../src/app/display-name.ts'

/**
 * 落地 URL 参数解析：邀请链接/内置游戏直达/调试开关都走这一条路。
 * 解析出错的症状是"点开邀请链接进错房间或进不去"，且只在真机复现。
 */
describe('房间码归一化', () => {
  it('统一大写并丢掉非法字符', () => {
    expect(normalizeRoomCode('ab3d5f')).toBe('AB3D5F')
    expect(normalizeRoomCode('AB-3D 5F')).toBe('AB3D5F')
  })

  it('可以从整条邀请链接里抠出来（用户习惯复制整条）', () => {
    expect(normalizeRoomCode('https://example.com/?room=ab3d5f&rom=x')).toBe('AB3D5F')
    expect(normalizeRoomCode('https://example.com/?a=1&room=AB3D5F')).toBe('AB3D5F')
  })

  it('最多 6 位、空值安全', () => {
    expect(normalizeRoomCode('ABCDEFGHI')).toBe('ABCDEF')
    expect(normalizeRoomCode(null)).toBe('')
    expect(normalizeRoomCode('')).toBe('')
  })
})

describe('指纹归一化', () => {
  it('接受 40 位十六进制并转小写', () => {
    const hex = 'A'.repeat(40)
    expect(normalizeSha1(hex)).toBe('a'.repeat(40))
  })

  it('半截/非法指纹一律当作"未提供"（避免拿垃圾去比对，报出迷惑的"不一致"）', () => {
    expect(normalizeSha1('0123456789abcdef')).toBe('')
    expect(normalizeSha1('z'.repeat(40))).toBe('')
    expect(normalizeSha1('')).toBe('')
    expect(normalizeSha1(null)).toBe('')
  })
})

describe('readUrlParams', () => {
  it('一次取出全部参数', () => {
    const sha = 'b'.repeat(40)
    const params = readUrlParams(`?room=ab3d5f&rom=${sha}&name=Contra.nes&game=dabg`)
    expect(params).toEqual({
      room: 'AB3D5F',
      romSha1: sha,
      romName: 'Contra.nes',
      game: 'dabg',
      spectate: false,
    })
  })

  it('什么都没带时全是空串（而不是 undefined）', () => {
    const empty = { room: '', romSha1: '', romName: '', game: '', spectate: false }
    expect(readUrlParams('')).toEqual(empty)
    expect(readUrlParams(null)).toEqual(empty)
  })

  it('spectate=1 才是观众链接（其它值一律当玩家，避免"手滑变成只看不打"）', () => {
    expect(readUrlParams('?room=AB3D5F&spectate=1').spectate).toBe(true)
    expect(readUrlParams('?room=AB3D5F&spectate=0').spectate).toBe(false)
    expect(readUrlParams('?room=AB3D5F').spectate).toBe(false)
  })

  it('文件名去掉首尾空格', () => {
    expect(readUrlParams('?name=%20Contra.nes%20').romName).toBe('Contra.nes')
  })
})

describe('大厅昵称', () => {
  const fakeStorage = (initial?: string) => {
    const data = new Map<string, string>()
    if (initial) data.set('erg.player-tag', initial)
    return {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => void data.set(key, value),
      data,
    }
  }

  it('指纹前 4 位 + 本机后缀（同一个 ROM 的两个人不会撞名）', () => {
    const storage = fakeStorage('4321')
    const first = displayName('abcd1234'.padEnd(40, '0'), storage)
    const second = displayName('abcd1234'.padEnd(40, '0'), { ...fakeStorage('8765'), ...{} } as never)
    expect(first).toBe('玩家-abcd21')
    expect(second).toMatch(/^玩家-abcd\d{2}$/)
  })

  it('没有存过后缀时会生成并写回（下次还是同一个名字）', () => {
    const storage = fakeStorage()
    const name = displayName('f'.repeat(40), storage)
    expect(storage.data.get('erg.player-tag')).toBeTruthy()
    expect(displayName('f'.repeat(40), storage)).toBe(name)
  })

  it('localStorage 不可用也不崩（隐私模式）', () => {
    const broken = {
      getItem: () => {
        throw new Error('denied')
      },
      setItem: () => {
        throw new Error('denied')
      },
    }
    expect(displayName('a'.repeat(40), broken)).toMatch(/^玩家-aaaa\d{2}$/)
  })
})
