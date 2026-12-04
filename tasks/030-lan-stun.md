# 030 · 局域网 STUN 地址反射

## 问题

VPN 关闭后，局域网 P2P 仍因 Chrome mDNS host candidate 无法解析而超时；
强制关闭 mDNS 隐藏后 P2P 正常。需要一个不依赖 mDNS、也不引入 TURN 中继的局域网方案。

## 方案

- 服务进程启动最小 STUN Binding 服务（UDP 3478，`ERG_STUN=0` 关闭）；
- 前端在同源主机名上自动使用 `stun:<hostname>:3478`，排在公共 STUN 之前；
- 服务端只反射来源地址，不转发游戏数据；
- 状态条把私有 srflx 候选显示为 `P2P · 局域网`；
- 补充 STUN 单测、部署配置和 ADR 0006。

## 验收

- STUN 单测：Binding Request 返回正确的 MAPPED/XOR-MAPPED；
- 关闭 VPN、两端默认浏览器（mDNS 仍开启）时，经局域网 STUN 能建立 P2P；
- 中继模式、ROM P2P-only 边界和协议版本不变；
- `pnpm verify` 全绿。
