import { describe, expect, it } from 'vitest'
import { TRANSPORT_KIND } from '../src/index.ts'

describe('webrtc transport', () => {
  it('传输标识与 loopback 不同（用于运行时断言两条链路不混淆）', () => {
    expect(TRANSPORT_KIND).toBe('webrtc')
  })
})
