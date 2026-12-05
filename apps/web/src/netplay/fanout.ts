/**
 * 把多条传输合成一条（观战用）。
 *
 * 为什么要它：锁步会话只认一条 `Transport`，但房主需要同时连"另一个玩家"和"若干观众"。
 * 观众只收输入流（每帧几十字节），星形拓扑足够，不必做 mesh。
 *
 * 语义：
 *   - `send(raw)` 发给**所有**成员（房主自己的输入：玩家和观众都要）；
 *   - `onMessage` 把任一成员收到的消息交出来（对端发来的输入包）。
 * 房主收到受邀方输入后转给观众，直接用 `send` 即可 —— 回声给受邀方本人无害
 * （输入包带 slot，玩家侧会忽略自己的 slot）。
 */
import type { Transport } from '@erg/protocol'

export interface FanoutMember {
  /** 诊断/日志用（peerId） */
  id: string
  transport: Transport
}

export interface FanoutTransport extends Transport {
  /** 当前成员数（观众进来/退出会变） */
  readonly memberCount: number
  /** 是否有成员经中继（ROM 传输必须为 false，见 rom-handoff.ts） */
  readonly hasRelay: boolean
}

export function createFanoutTransport(members: FanoutMember[]): FanoutTransport {
  const list = [...members]
  const handlers = new Set<(raw: string) => void>()
  const offs: Array<() => void> = []

  const attach = (member: FanoutMember): void => {
    offs.push(
      member.transport.onMessage((raw) => {
        for (const handler of handlers) handler(raw)
      }),
    )
  }
  for (const member of list) attach(member)

  return {
    kind: 'fanout',
    get memberCount() {
      return list.length
    },
    get hasRelay() {
      return list.some(
        (member) =>
          member.transport.kind === 'relay' ||
          (member.transport as Transport & { readonly hasRelay?: boolean }).hasRelay === true,
      )
    },
    send(raw) {
      for (const member of list) member.transport.send(raw)
    },
    onMessage(handler) {
      handlers.add(handler)
      return () => {
        handlers.delete(handler)
      }
    },
    close() {
      for (const off of offs) off()
      offs.length = 0
      for (const member of list) member.transport.close()
    },
  }
}
