import { describe, expect, it } from 'vitest'
import { classifyCandidateAddress, classifyConnectionPath } from '../src/index.ts'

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
