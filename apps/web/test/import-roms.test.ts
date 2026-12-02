import { describe, expect, it } from 'vitest'
import { buildTestRom } from '../../../packages/emulator-core/tools/test-rom.ts'
import { describeImport, importRomFiles, pickRomFiles } from '../src/app/import-roms.ts'

/**
 * 批量导入的分类规则。
 *
 * 真实场景：用户拖进 500 个 .nes（整包合集 + 自己下的几个），
 * 里面必然混着重复、坏文件、不支持的 mapper。如果只是"导进去了/没导进去"，
 * 用户根本不知道少了什么 —— 所以这里的每条分支都要有明确归属。
 */
const batteryRom = buildTestRom({ battery: true })
const plainRom = buildTestRom()

/** 造一个 File（node 24 有 File/Blob） */
const romFile = (name: string, bytes: Uint8Array): File =>
  new File([new Uint8Array(bytes)], name, { type: 'application/octet-stream' })

function deps(existing: { sha1s?: string[]; names?: string[] } = {}) {
  const hashes = new Set(existing.sha1s ?? [])
  const saved: Array<{ sha1: string; name: string }> = []
  return {
    saved,
    deps: {
      has: (sha1: string) => hashes.has(sha1),
      knownNames: new Set(existing.names ?? []),
      save: async (meta: { sha1: string; name: string }) => {
        hashes.add(meta.sha1)
        saved.push({ sha1: meta.sha1, name: meta.name })
      },
    },
  }
}

describe('批量导入', () => {
  it('一次导入多份：全部进库、按指纹去重', async () => {
    const { deps: d, saved } = deps()
    const summary = await importRomFiles(
      [romFile('a.nes', plainRom), romFile('b.nes', batteryRom), romFile('a-copy.nes', plainRom)],
      d,
    )
    expect(summary.added.map((item) => item.name)).toEqual(['a.nes', 'b.nes'])
    expect(summary.duplicates.map((item) => item.name)).toEqual(['a-copy.nes'])
    expect(saved).toHaveLength(2)
    // 汇总只保留元数据：2000 份合集导入后，Home 的 state 不能继续背着整个库的字节
    expect(summary.added[0]).not.toHaveProperty('data')
  })

  it('库里已有的指纹直接跳过（不重复占用空间）', async () => {
    const { deps: d } = deps({ sha1s: [] })
    const first = await importRomFiles([romFile('a.nes', plainRom)], d)
    const sha1 = first.added[0]!.sha1
    const again = d.has(sha1)
      ? await importRomFiles([romFile('renamed.nes', plainRom)], d)
      : await importRomFiles([romFile('renamed.nes', plainRom)], d)
    expect(again.duplicates).toHaveLength(1)
    expect(again.added).toHaveLength(0)
  })

  it('不是 ROM / mapper 不支持 → 归到 unsupported，并说明原因', async () => {
    const { deps: d, saved } = deps()
    const notNes = new File([new Uint8Array([1, 2, 3, 4])], 'readme.nes')
    // iNES 1.0：mapper 低 4 位在 flags6 高半字节，高 4 位在 flags7 高半字节 → 24 = 0x80 / 0x10
    const vrc6Bytes = new Uint8Array(plainRom)
    vrc6Bytes[6] = 0x80
    vrc6Bytes[7] = 0x10
    const vrc6File = romFile('vrc6.nes', vrc6Bytes)

    const summary = await importRomFiles([notNes, vrc6File], d)
    // 两个都算"不支持"，但处理不同：
    //   头部都解析不出来的（readme.nes）不入库；mapper 不支持的要入库并带 problem，
    //   这样合集用户可以"筛选不支持 → 全选 → 一次性删掉"。
    expect(summary.unsupported).toHaveLength(2)
    expect(summary.unsupported.map((item) => item.name)).toEqual(['readme.nes', 'vrc6.nes'])
    expect(summary.unsupported[1]?.reason).toMatch(/mapper 24|VRC6/)
    expect(saved).toHaveLength(1)
    expect(saved[0]?.name).toBe('vrc6.nes')
  })

  it('超过 4MB 直接拒绝（改名成 .nes 的 zip/ISO）', async () => {
    const { deps: d, saved } = deps()
    const huge = new File([new Uint8Array(5 * 1024 * 1024)], 'huge.nes')
    const summary = await importRomFiles([huge], d)
    expect(summary.unsupported[0]?.reason).toContain('4MB')
    expect(saved).toHaveLength(0) // 连内容都不读，自然不入库
  })

  it('写入失败（如配额不足）单独归类，不中断整批', async () => {
    const hashes = new Set<string>()
    const summary = await importRomFiles([romFile('a.nes', plainRom), romFile('b.nes', batteryRom)], {
      has: (sha1) => hashes.has(sha1),
      knownNames: new Set(),
      save: async (meta) => {
        if (meta.name === 'a.nes') throw new Error('QuotaExceededError')
        hashes.add(meta.sha1)
      },
    })
    expect(summary.failed).toHaveLength(1)
    expect(summary.failed[0]?.error).toContain('Quota')
    expect(summary.added).toHaveLength(1) // 后面那份照常导入
  })

  it('同名不同指纹要提醒（用户很可能下重了，但内容不同）', async () => {
    const { deps: d } = deps({ names: ['contra.nes'] })
    const summary = await importRomFiles([romFile('contra.nes', plainRom)], d)
    expect(summary.added).toHaveLength(1)
    expect(summary.sameName).toEqual(['contra.nes'])
  })

  it('进度回调按文件推进并收尾到 total', async () => {
    const { deps: d } = deps()
    const progress: number[] = []
    await importRomFiles([romFile('a.nes', plainRom), romFile('b.nes', batteryRom)], d, {
      onProgress: (done) => progress.push(done),
      yieldEvery: 0,
    })
    expect(progress[0]).toBe(0)
    expect(progress.at(-1)).toBe(2)
  })

  it('大合集可以降低进度回调频率，但仍以 total 收尾', async () => {
    const { deps: d } = deps()
    const progress: number[] = []
    await importRomFiles(
      [
        romFile('a.nes', plainRom),
        romFile('b.nes', batteryRom),
        romFile('c.nes', plainRom),
        romFile('d.nes', new Uint8Array(0)),
      ],
      d,
      {
        onProgress: (done) => progress.push(done),
        yieldEvery: 0,
        progressEvery: 2,
      },
    )
    expect(progress[0]).toBe(0)
    expect(progress.at(-1)).toBe(4)
    expect(progress.length).toBeLessThan(4)
  })

  it('可取消：已处理的保留，剩下的不再读', async () => {
    const { deps: d, saved } = deps()
    const controller = new AbortController()
    const summary = await importRomFiles(
      [romFile('a.nes', plainRom), romFile('b.nes', batteryRom), romFile('c.nes', plainRom)],
      d,
      {
        signal: controller.signal,
        yieldEvery: 0,
        onProgress: (done) => {
          if (done >= 1) controller.abort()
        },
      },
    )
    expect(saved.length).toBeLessThan(3)
    expect(summary.added.length).toBe(saved.length)
    expect(summary.aborted).toBe(true)
  })
})

describe('导入结果的文案', () => {
  it('只列非零项（别让用户读一堆"0 个"）', () => {
    expect(
      describeImport({
        added: [{}, {}] as never,
        duplicates: [{}] as never,
        unsupported: [],
        failed: [],
        sameName: [],
      }),
    ).toBe('新增 2 · 重复跳过 1')
  })
})

describe('文件挑选', () => {
  it('只收 .nes（目录导入时混进来的说明文件不算）', () => {
    const files = [
      romFile('a.nes', plainRom),
      romFile('b.NES', plainRom),
      new File([new Uint8Array(1)], 'readme.txt'),
      new File([new Uint8Array(1)], 'cover.jpg'),
    ]
    expect(pickRomFiles(files).map((file) => file.name)).toEqual(['a.nes', 'b.NES'])
  })

  it('空输入安全', () => {
    expect(pickRomFiles(null)).toEqual([])
    expect(pickRomFiles([])).toEqual([])
  })
})
