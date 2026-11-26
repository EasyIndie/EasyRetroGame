import { buildTestRom } from '@erg/emulator-core/tools/test-rom'

/**
 * 开发/验收专用：一键加载内置的无版权测试 ROM。
 * 生产环境也会出现（它是合法内容），但文案明确说明用途，避免和"分发游戏"混淆。
 */
export function LoadingTestRom(props: { disabled: boolean; onLoad(file: File): void }) {
  return (
    <button
      type="button"
      className="link"
      data-testid="load-test-rom"
      disabled={props.disabled}
      onClick={() => {
        const rom = buildTestRom()
        const bytes = new Uint8Array(rom.byteLength)
        bytes.set(rom)
        props.onLoad(new File([bytes], 'minimal-nrom.nes', { type: 'application/octet-stream' }))
      }}
    >
      没有 ROM？用内置测试 ROM 试玩
    </button>
  )
}
