import { describe, expect, it } from 'vitest'
import { SERVER_BOOTSTRAP } from '../src/signaling.ts'

describe('server bootstrap contract', () => {
  it('服务端职责中不含任何 ROM/画面/输入通道', () => {
    expect(SERVER_BOOTSTRAP.forbidden).toEqual(['rom-content', 'frame-buffer', 'input-stream'])
    expect(SERVER_BOOTSTRAP.responsibilities).not.toContain('rom-content')
  })
})
