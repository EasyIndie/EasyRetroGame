import { describe, expect, it } from 'vitest'
import type { Transport } from '@erg/protocol'
import { createFanoutTransport } from '../src/netplay/fanout.ts'

const fake = (kind: string): Transport => ({
  kind,
  send() {},
  onMessage() {
    return () => {}
  },
  close() {},
})

describe('fanout transport', () => {
  it('全部是 P2P/广播成员时没有中继（ROM 直传允许）', () => {
    const fanout = createFanoutTransport([
      { id: 'a', transport: fake('webrtc') },
      { id: 'b', transport: fake('broadcast') },
    ])
    expect(fanout.hasRelay).toBe(false)
    fanout.close()
  })

  it('任一成员走中继就标记 hasRelay（ROM 直传必须拒绝）', () => {
    const fanout = createFanoutTransport([
      { id: 'p2p', transport: fake('webrtc') },
      { id: 'relay', transport: fake('relay') },
    ])
    expect(fanout.hasRelay).toBe(true)
    fanout.close()
  })
})
