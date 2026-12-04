# ADR 0006 · 局域网 STUN 地址反射

- 状态：已接受
- 日期：2026-12

## 背景

联机使用 WebRTC 延迟锁步，P2P 需要可用的 ICE candidate。Chrome 默认把本地
host candidate 隐藏成 mDNS（`xxxx.local`）；在 macOS 防火墙 stealth、部分 AP、
企业网里 mDNS 解析会被拦截，两端只剩公网 srflx，P2P 超时后只能降级中继。

实测：关闭 VPN 后，同一局域网的 MacBook Pro 与 MacBook Air 仍然无法 P2P；
临时关闭浏览器 mDNS 隐藏后立即直连成功，确认阻塞点是 mDNS，而不是 VPN 或锁步引擎。

## 决策

在应用服务进程内增加一个**最小 STUN Binding 服务**（UDP，默认 3478）：

- 只处理 Binding Request，返回来源地址的 MAPPED/XOR-MAPPED；
- 不认证、不分配中继、不读取或转发任何游戏数据；
- 前端默认把 `stun:<页面主机名>:3478` 排在其他公共 STUN 之前；
- 局域网内浏览器通过 NAS 这个 STUN 得到私有 srflx 地址（例如 `192.168.0.35`），
  不依赖 mDNS，也不需要 TURN；
- `ERG_STUN=0` 可关闭，`ERG_STUN_PORT` 可改端口；STUN 默认绑定 `0.0.0.0`，
  即使 HTTP 只绑回环也能被局域网设备访问。

## 非目标

- 不做 TURN 中继；不改变 ADR 0003 的 ROM 只能 P2P 直传边界；
- 不替代公网 STUN；公网/严格 NAT 仍可能需要 TURN 或继续使用中继；
- 不把 STUN 暴露到不可信公网；NAS 部署仍建议只在内网使用。

## 后果

- NAS/路由器需要允许 UDP 3478（或配置的端口）入站；
- STUN 服务只看到来源 IP/端口，不接触 ROM 或任何房间内容；
- 网络环境没有开放 UDP 时，ICE 继续使用原有公共 STUN/mDNS/中继路径，不会阻塞启动。
