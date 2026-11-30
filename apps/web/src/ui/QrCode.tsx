import { useMemo } from 'react'
import qrcode from 'qrcode-generator'

/**
 * 邀请链接的二维码。
 *
 * 为什么需要它：邀请链接最自然的用法是"手机扫一下"，而不是让人把它从电脑上抄到手机里 ——
 * 手抄 6 位房间码 + 40 位指纹基本不现实。
 *
 * 实现选择：用 `qrcode-generator`（MIT、无依赖、纯同步）算出模块矩阵，自己渲染成 SVG。
 *   - 不引 canvas：SVG 是矢量的，任意 DPI 都清晰，也能跟随主题色；
 *   - 整块路径一次画完（每行合并成一条 M…h…v…h…），29×29 的码只有几 KB DOM。
 *
 * 纠错级别用 M（约 15% 容错）：邀请链接不算长，M 在"扫得动"和"码不密"之间比较平衡；
 * 手机对着电脑屏幕扫、有反光和摩尔纹时，L 容易失败。
 */
export interface QrCodeProps {
  value: string
  /** 渲染尺寸（CSS 像素） */
  size?: number
  label?: string
}

export function QrCode(props: QrCodeProps) {
  const { value, size = 168, label = '邀请链接二维码' } = props

  const { path, modules } = useMemo(() => {
    const qr = qrcode(0, 'M')
    qr.addData(value)
    qr.make()
    const count = qr.getModuleCount()

    // 每行把连续的黑格合成一段水平线：M x y h w v1 h -w z
    const parts: string[] = []
    for (let row = 0; row < count; row += 1) {
      let col = 0
      while (col < count) {
        if (!qr.isDark(row, col)) {
          col += 1
          continue
        }
        let run = 1
        while (col + run < count && qr.isDark(row, col + run)) run += 1
        parts.push(`M${col} ${row}h${run}v1h-${run}z`)
        col += run
      }
    }
    return { path: parts.join(''), modules: count }
  }, [value])

  /**
   * 让每个模块正好落在整数像素上。
   *
   * 固定 150px 时 29 个模块 → 5.17px/模块，浏览器做亚像素插值，模块边缘发灰 ——
   * 实测那样手机扫不出来（同一张码用整数倍缩放就能扫）。
   * 所以按请求尺寸反算整数倍（至少 3px/模块），实际尺寸可能略大于 `size`。
   */
  const scale = Math.max(3, Math.round(size / (modules + 4)))
  const pixels = (modules + 4) * scale

  return (
    <svg
      className="qr"
      viewBox={`-2 -2 ${modules + 4} ${modules + 4}`}
      width={pixels}
      height={pixels}
      role="img"
      aria-label={label}
      data-testid="invite-qr"
      data-qr-value={value}
      shapeRendering="crispEdges"
    >
      {/* 白底是二维码的一部分：深色主题下也必须保证对比度，所以不跟随背景令牌 */}
      <rect x={-2} y={-2} width={modules + 4} height={modules + 4} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  )
}
