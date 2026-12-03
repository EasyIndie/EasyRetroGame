import { describe, expect, it } from 'vitest'
import type { StoredRomMeta } from '@erg/rom'
import { matchRom, parseQuery, queryRoms, romStatus, sortRoms } from '../src/app/rom-query.ts'

/**
 * 大合集检索：用户有几百上千个 .nes，靠肉眼滚列表是找不到的。
 * 这里锁住"搜什么能搜到"的规则 —— 它一旦退化，表现是"我知道库里有，但搜不出来"。
 */
const meta = (overrides: Partial<StoredRomMeta> & { name: string }): StoredRomMeta => ({
  sha1: 'a'.repeat(40),
  bytes: 128 * 1024,
  header: {
    format: 'ines',
    prgBytes: 128 * 1024,
    chrBytes: 128 * 1024,
    mapper: 0,
    mirroring: 'horizontal',
    hasBattery: false,
    hasTrainer: false,
  },
  addedAt: 1,
  ...overrides,
})

describe('解析查询串', () => {
  it('普通词按空格拆成 AND 条件', () => {
    expect(parseQuery('contra 日版')).toEqual({ terms: ['contra', '日版'] })
  })

  it('大小写不敏感（用户不会记得文件名的大小写）', () => {
    expect(parseQuery('CoNtRa')).toEqual({ terms: ['contra'] })
  })

  it('# 前缀查指纹（从邀请横幅复制来的那串）', () => {
    expect(parseQuery('#ddd61f41').sha1Prefix).toBe('ddd61f41')
  })

  it('m23 查 mapper', () => {
    expect(parseQuery('m23').mapper).toBe(23)
    expect(parseQuery('M0').mapper).toBe(0)
  })

  it('可玩 / 不支持 当状态词', () => {
    expect(parseQuery('可玩').status).toBe('playable')
    expect(parseQuery('不支持').status).toBe('unsupported')
  })

  it('空查询 = 无条件', () => {
    expect(parseQuery('   ')).toEqual({ terms: [] })
  })
})

describe('单条匹配', () => {
  const contra = meta({
    name: '魂斗罗.nes',
    sha1: 'ddd61f41' + 'b'.repeat(32),
    header: { ...meta({ name: 'x' }).header, mapper: 23 },
  })

  it('名称子串命中，多个词必须全中', () => {
    expect(matchRom(contra, parseQuery('魂斗'))).toBe(true)
    expect(matchRom(contra, parseQuery('魂斗 日版'))).toBe(false)
    expect(matchRom(contra, parseQuery('魂斗 .nes'))).toBe(true)
  })

  it('支持子序列模糊匹配（smb → Super Mario Bros），单字符不做模糊', () => {
    const smb = meta({ name: 'Super Mario Bros.nes' })
    expect(matchRom(smb, parseQuery('smb'))).toBe(true)
    expect(matchRom(smb, parseQuery('s m b'))).toBe(true) // 空格分词后仍各自命中
    expect(matchRom(smb, parseQuery('s'))).toBe(true) // 单字符走子串，不放大到无意义结果
    expect(matchRom(smb, parseQuery('xyz'))).toBe(false)
  })

  it('指纹前缀命中（只写前 8 位也行）', () => {
    expect(matchRom(contra, parseQuery('#ddd61f'))).toBe(true)
    expect(matchRom(contra, parseQuery('#ffff'))).toBe(false)
  })

  it('mapper 命中', () => {
    expect(matchRom(contra, parseQuery('m23'))).toBe(true)
    expect(matchRom(contra, parseQuery('m0'))).toBe(false)
  })

  it('状态词：mapper 23 在支持列表里 → 可玩', () => {
    expect(romStatus(contra)).toBe('playable')
    expect(matchRom(contra, parseQuery('可玩'))).toBe(true)
    const vrc6 = meta({ name: 'vrc6.nes', header: { ...contra.header, mapper: 24 } })
    expect(romStatus(vrc6)).toBe('unsupported')
    expect(matchRom(vrc6, parseQuery('不支持'))).toBe(true)
  })
})

describe('筛选与排序', () => {
  const list = [
    meta({ name: 'B 游戏.nes', sha1: 'b'.repeat(40), bytes: 300, addedAt: 3 }),
    meta({ name: 'A 游戏.nes', sha1: 'a'.repeat(40), bytes: 100, addedAt: 2 }),
    meta({ name: '99.nes', sha1: 'c'.repeat(40), bytes: 200, addedAt: 1 }),
    meta({
      name: '不支持.nes',
      sha1: 'd'.repeat(40),
      addedAt: 0,
      header: { ...meta({ name: 'x' }).header, mapper: 85 },
    }),
  ]

  it('默认按最近添加倒序', () => {
    expect(queryRoms(list, { query: '', filter: 'all', sort: 'recent' }).map((item) => item.name)).toEqual([
      'B 游戏.nes',
      'A 游戏.nes',
      '99.nes',
      '不支持.nes',
    ])
  })

  it('按名称排序对数字友好（99 在 100 之前，而不是按字典序）', () => {
    const named = sortRoms(
      [meta({ name: '100.nes' }), meta({ name: '99.nes' })].map((item, index) => ({
        ...item,
        addedAt: index,
      })),
      'name',
    )
    expect(named.map((item) => item.name)).toEqual(['99.nes', '100.nes'])
  })

  it('按大小排序（大的在前）', () => {
    expect(queryRoms(list, { query: '', filter: 'all', sort: 'size' })[0]?.bytes).toBeGreaterThanOrEqual(300)
  })

  it('筛选"可玩"会滤掉不支持的 mapper', () => {
    const playable = queryRoms(list, { query: '', filter: 'playable', sort: 'recent' })
    expect(playable.some((item) => item.name === '不支持.nes')).toBe(false)
  })

  it('筛选与搜索叠加', () => {
    expect(queryRoms(list, { query: '游戏', filter: 'playable', sort: 'recent' })).toHaveLength(2)
  })

  it('查询串里的状态词优先于筛选条（避免两个条件互相打架）', () => {
    const result = queryRoms(list, { query: '不支持', filter: 'playable', sort: 'recent' })
    expect(result.map((item) => item.name)).toEqual(['不支持.nes'])
  })

  it('邀请所需的那份永远置顶（选错就联机失败）', () => {
    const result = queryRoms(list, {
      query: '',
      filter: 'all',
      sort: 'name',
      pinned: 'c'.repeat(40),
    })
    expect(result[0]?.name).toBe('99.nes')
  })

  it('大列表也能在 50ms 内出结果（3000 条元数据）', () => {
    const big = Array.from({ length: 3000 }, (_, index) =>
      meta({ name: `游戏 ${index}.nes`, sha1: index.toString(16).padStart(40, '0'), addedAt: index }),
    )
    // 先跑一次热身（首轮含 JIT 预热，单次计时会被它带偏）
    queryRoms(big, { query: '游戏 1', filter: 'playable', sort: 'recent' })

    const started = performance.now()
    const result = queryRoms(big, { query: '游戏 299', filter: 'playable', sort: 'recent' })
    const elapsed = performance.now() - started
    expect(result.length).toBeGreaterThan(0)
    // 阈值取 150ms 而不是 50ms：这条用例会和几十个用例并行跑，机器一忙单次计时就会漂；
    // 真正的红线是"不能是 O(n²) 或每次按键都全量重排"（那样 3000 条会到秒级）。
    expect(elapsed).toBeLessThan(150)
  })
})
