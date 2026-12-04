import { describe, expect, it } from 'vitest'
import {
  classifyCandidateAddress,
  classifyConnectionPath,
  localStunServer,
  parseIceServers,
} from '../src/index.ts'

describe('WebRTC 路径诊断', () => {
  it('区分公网、私有、mDNS 和代理/VPN 虚拟地址', () => {
    expect(classifyCandidateAddress('8.8.8.8')).toBe('public')
    expect(classifyCandidateAddress('192.168.0.35')).toBe('private')
    expect(classifyCandidateAddress('10.0.0.8')).toBe('private')
    expect(classifyCandidateAddress('172.20.1.2')).toBe('private')
    expect(classifyCandidateAddress('169.254.10.2')).toBe('private')
    expect(classifyCandidateAddress('a1b2.local')).toBe('mdns')
    expect(classifyCandidateAddress('198.18.0.1')).toBe('virtual')
    expect(classifyCandidateAddress('198.19.1.1')).toBe('virtual')
    expect(classifyCandidateAddress('100.100.1.1')).toBe('virtual')
    expect(classifyCandidateAddress('fd00:1234::10')).toBe('private')
    expect(classifyCandidateAddress('2408:8207::1')).toBe('public')
    expect(classifyCandidateAddress(undefined)).toBe('unknown')
  })

  it('同局域网 host 候选归类为局域网直连', () => {
    expect(
      classifyConnectionPath(
        { localType: 'host', localAddress: '192.168.0.35' },
        { remoteType: 'host', remoteAddress: '192.168.0.33' },
      ),
    ).toBe('lan')
    expect(
      classifyConnectionPath(
        { localType: 'host', localAddress: 'a1b2.local' },
        { remoteType: 'host', remoteAddress: 'c3d4.local' },
      ),
    ).toBe('lan')
    // 局域网 STUN 的 srflx 地址是私有 IP，也应显示为局域网直连
    expect(
      classifyConnectionPath(
        { localType: 'srflx', localAddress: '192.168.0.35' },
        { remoteType: 'srflx', remoteAddress: '192.168.0.26' },
      ),
    ).toBe('lan')
    // stats 里 host 候选地址被 mDNS 隐藏为空，但对端是私有 srflx：仍是局域网
    expect(
      classifyConnectionPath(
        { localType: 'host', localAddress: '' },
        { remoteType: 'srflx', remoteAddress: '192.168.0.26' },
      ),
    ).toBe('lan')
  })

  it('代理/VPN 虚拟网卡优先标记，避免误报成局域网', () => {
    expect(
      classifyConnectionPath(
        { localType: 'host', localAddress: '198.18.0.1' },
        { remoteType: 'host', remoteAddress: '198.18.0.1' },
      ),
    ).toBe('virtual')
    expect(
      classifyConnectionPath(
        { localType: 'host', localAddress: '100.100.1.1' },
        { remoteType: 'host', remoteAddress: '100.100.1.2' },
      ),
    ).toBe('virtual')
  })

  it('局域网 STUN 会排在默认公共 STUN 之前', () => {
    expect(localStunServer('game.home')).toEqual([{ urls: 'stun:game.home:3478' }])
    expect(parseIceServers(null, localStunServer('game.home'))[0]).toEqual({ urls: 'stun:game.home:3478' })
    expect(parseIceServers('none', localStunServer('game.home'))).toEqual([])
  })

  it('srflx / 公网地址归类为公网 P2P，relay 单独归类', () => {
    expect(
      classifyConnectionPath(
        { localType: 'host', localAddress: '192.168.0.35' },
        { remoteType: 'srflx', remoteAddress: '64.176.82.52' },
      ),
    ).toBe('wan')
    expect(
      classifyConnectionPath(
        { localType: 'relay', localAddress: '10.0.0.1' },
        { remoteType: 'host', remoteAddress: '192.168.0.33' },
      ),
    ).toBe('relay')
  })
})
