import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { frameRows } from '../src/contract.ts'
import { loadCoreFromDisk } from '../src/node.ts'
import { parseHeader, isSupportedMapper } from '../../rom/src/index.ts'

/**
 * 真实商业 ROM 的本地验证（env 门控）。
 *
 * - 只在 `ROM_CONTRA=/path/to/contra.nes` 时运行；CI 无 ROM 时自动跳过。
 * - **不写入任何文件、不记录 ROM 哈希**：验证只发生在内存里（ADR 0003）。
 * - 目的：证明"确定性"来自内核，而不是来自我们自己造的测试 ROM。
 */
const romPath = process.env.ROM_CONTRA
const describeReal = romPath ? describe : describe.skip

describeReal('真实 ROM · 魂斗罗（env: ROM_CONTRA）', () => {
  const rom = romPath ? new Uint8Array(readFileSync(romPath)) : new Uint8Array()

  // 固定脚本：前 120 帧按 START 进游戏，之后 15 帧 B+右 / 15 帧松开
  const bitsForFrame = (frame: number): number =>
    frame < 120 ? 0x08 : frame % 30 < 15 ? (1 << 0) | (1 << 7) : 0

  const hashFrame = (
    ref: ReturnType<Awaited<ReturnType<typeof loadCoreFromDisk>>['emulator']['runFrame']>,
  ) => {
    const hash = createHash('sha256')
    for (const row of frameRows(ref)) hash.update(row)
    return hash.digest('hex')
  }

  async function runSession(frameCount: number) {
    const audio = createHash('sha256')
    const { emulator } = await loadCoreFromDisk({
      coreId: 'quicknes',
      onAudio: (chunk) => audio.update(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength)),
    })
    const av = emulator.loadRom(rom)
    const frames: string[] = []
    for (let frame = 0; frame < frameCount; frame += 1) {
      emulator.setInput(0, bitsForFrame(frame))
      frames.push(hashFrame(emulator.runFrame()))
    }
    const state = emulator.serialize()

    const ahead: string[] = []
    for (let step = 0; step < 5; step += 1) {
      emulator.setInput(0, bitsForFrame(frameCount + step))
      ahead.push(hashFrame(emulator.runFrame()))
    }
    emulator.deserialize(state)
    const replay: string[] = []
    for (let step = 0; step < 5; step += 1) {
      emulator.setInput(0, bitsForFrame(frameCount + step))
      replay.push(hashFrame(emulator.runFrame()))
    }
    emulator.destroy()
    return { av, frames, audio: audio.digest('hex'), state, ahead, replay }
  }

  it('mapper 受支持且 ROM 结构合法', () => {
    const header = parseHeader(rom)
    expect(isSupportedMapper(header.mapper)).toBe(true)
    expect(rom.byteLength).toBeGreaterThan(header.prgBytes)
  })

  it('可加载并连续运行 300 帧', async () => {
    const session = await runSession(300)
    // 256 宽：横向 overscan 打开（左右各 8px 不能裁，很多游戏把球拍/血条画在那里）
    expect(session.av.width).toBe(256)
    expect(session.av.height).toBe(224)
    expect(session.frames).toHaveLength(300)
    expect(new Set(session.frames).size).toBeGreaterThan(5)
  })

  it('两次独立会话的帧缓冲与音频逐位一致', async () => {
    const [first, second] = await Promise.all([runSession(300), runSession(300)])
    expect(second.frames).toEqual(first.frames)
    expect(second.audio).toBe(first.audio)
    expect(Buffer.compare(Buffer.from(second.state), Buffer.from(first.state))).toBe(0)
  })

  it('存档恢复后帧序列一致（联机重连的前提）', async () => {
    const session = await runSession(300)
    expect(session.replay).toEqual(session.ahead)
  })
})
