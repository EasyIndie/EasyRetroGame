/**
 * WebGL2 渲染器：把内核帧缓冲直接上行成纹理，整数缩放到画布。
 *
 * 关键点：
 *   - RGB565 用 `UNPACK_ROW_LENGTH` 直接上传，不做 CPU 逐像素转换（避免每帧 105KB 的 JS 开销）；
 *   - 行距（pitch）可能大于 width×2，用 UNPACK_ROW_LENGTH 处理，避免先拷贝；
 *   - 整数缩放在设备像素上计算，保证像素不糊、不出现不均匀拉伸；
 *   - 若驱动不支持 RGB565 内部格式，自动降级为 RGBA8888（CPU 转换一次，行为一致）。
 */
import type { FrameRef, PixelFormat } from '@erg/emulator-core'

export interface RendererStats {
  scale: number
  backend: 'rgb565' | 'rgba' | 'canvas2d'
  drawCalls: number
}

export interface Renderer {
  readonly stats: RendererStats
  draw(frame: FrameRef): void
  /** 画布尺寸或 DPR 变化后调用（也会在每帧 draw 里自动检测） */
  resize(): void
  dispose(): void
}

const VERTEX_SHADER = `#version 300 es
in vec2 a_position;
out vec2 v_uv;
void main() {
  v_uv = vec2((a_position.x + 1.0) * 0.5, 1.0 - (a_position.y + 1.0) * 0.5);
  gl_Position = vec4(a_position, 0.0, 1.0);
}`

const FRAGMENT_SHADER = `#version 300 es
precision mediump float;
in vec2 v_uv;
uniform sampler2D u_texture;
out vec4 outColor;
void main() {
  outColor = texture(u_texture, v_uv);
}`

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type)
  if (!shader) throw new Error('无法创建 shader')
  gl.shaderSource(shader, source)
  gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader)
    gl.deleteShader(shader)
    throw new Error(`shader 编译失败：${log ?? 'unknown'}`)
  }
  return shader
}

function link(gl: WebGL2RenderingContext): WebGLProgram {
  const program = gl.createProgram()
  if (!program) throw new Error('无法创建 program')
  gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERTEX_SHADER))
  gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER))
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(`program 链接失败：${gl.getProgramInfoLog(program) ?? 'unknown'}`)
  }
  return program
}

/** RGB565 源 → RGBA8888（仅在驱动不支持 RGB565 纹理时使用） */
function rgb565ToRgba(source: Uint8Array, width: number, height: number, pitch: number): Uint8Array {
  const out = new Uint8Array(width * height * 4)
  const view = new DataView(source.buffer, source.byteOffset, source.byteLength)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const value = view.getUint16(y * pitch + x * 2, true)
      const r = (value >> 11) & 0x1f
      const g = (value >> 5) & 0x3f
      const b = value & 0x1f
      const offset = (y * width + x) * 4
      out[offset] = (r * 255) / 31
      out[offset + 1] = (g * 255) / 63
      out[offset + 2] = (b * 255) / 31
      out[offset + 3] = 255
    }
  }
  return out
}

/**
 * 先用**临时画布**探测 WebGL2 是否真的可用。
 *
 * 必须先探测再决定：一个 canvas 只能持有一种上下文，一旦调用过 getContext('webgl2')
 * （哪怕拿到的是 lost 上下文，例如本机 Playwright 的 WebKit mac13 构建），
 * 之后 getContext('2d') 会返回 null —— 后备渲染器就没机会了。
 */
function webgl2Usable(): boolean {
  try {
    const probe = document.createElement('canvas')
    const gl = probe.getContext('webgl2', { alpha: false, antialias: false })
    if (!gl || gl.isContextLost()) return false
    const program = gl.createProgram()
    if (!program) return false
    gl.getExtension('WEBGL_lose_context')?.loseContext()
    return true
  } catch {
    return false
  }
}

export function createRenderer(canvas: HTMLCanvasElement): Renderer {
  if (webgl2Usable()) {
    const renderer = createWebGlRenderer(canvas)
    if (renderer) return renderer
    // 探测通过但真实初始化失败：此时画布已被 webgl2 占用，无法再降级到 2D
    throw new Error('WebGL2 初始化失败（画布上下文已被占用）')
  }
  return createCanvas2DRenderer(canvas)
}

/**
 * 2D 后备渲染器：某些浏览器（本机 Playwright 的 WebKit mac13 构建实测）WebGL2 上下文
 * 一创建就是 lost 状态，createProgram 返回 null。为了"跨平台一致"必须能降级，
 * 否则同一份代码在 Safari 上直接黑屏。
 * 代价：每帧 CPU 上做一次 RGB565→RGBA 转换（240×224 约 0.5–1ms），画面表现与 WebGL 一致。
 */
function createCanvas2DRenderer(canvas: HTMLCanvasElement): Renderer {
  const context = canvas.getContext('2d')
  if (!context) throw new Error('当前浏览器不支持 Canvas 2D')
  const offscreen = document.createElement('canvas')
  const offscreenContext = offscreen.getContext('2d')
  if (!offscreenContext) throw new Error('无法创建离屏 Canvas')
  let imageData: ImageData | null = null
  const stats: RendererStats = { scale: 1, backend: 'canvas2d', drawCalls: 0 }

  return {
    stats,
    resize() {
      const dpr = Math.min(globalThis.devicePixelRatio ?? 1, 3)
      const width = Math.max(1, Math.round((canvas.clientWidth || canvas.width) * dpr))
      const height = Math.max(1, Math.round((canvas.clientHeight || canvas.height) * dpr))
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width
        canvas.height = height
      }
    },
    draw(frame) {
      if (frame.format !== 2) throw new Error('2D 后备渲染器目前只支持 RGB565')
      if (offscreen.width !== frame.width || offscreen.height !== frame.height) {
        offscreen.width = frame.width
        offscreen.height = frame.height
        imageData = offscreenContext.createImageData(frame.width, frame.height)
      }
      if (!imageData) return
      const rgba = imageData.data
      const view = new DataView(frame.bytes.buffer, frame.bytes.byteOffset, frame.bytes.byteLength)
      for (let y = 0; y < frame.height; y += 1) {
        for (let x = 0; x < frame.width; x += 1) {
          const value = view.getUint16(y * frame.pitch + x * 2, true)
          const offset = (y * frame.width + x) * 4
          rgba[offset] = (((value >> 11) & 0x1f) * 255) / 31
          rgba[offset + 1] = (((value >> 5) & 0x3f) * 255) / 63
          rgba[offset + 2] = ((value & 0x1f) * 255) / 31
          rgba[offset + 3] = 255
        }
      }
      offscreenContext.putImageData(imageData, 0, 0)

      this.resize()
      const fitScale = Math.min(canvas.width / frame.width, canvas.height / frame.height)
      const scale = fitScale >= 1 ? Math.floor(fitScale) : fitScale
      const drawWidth = Math.round(frame.width * scale)
      const drawHeight = Math.round(frame.height * scale)
      stats.scale = scale

      context.imageSmoothingEnabled = false
      context.fillStyle = '#000'
      context.fillRect(0, 0, canvas.width, canvas.height)
      context.drawImage(
        offscreen,
        0,
        0,
        frame.width,
        frame.height,
        Math.floor((canvas.width - drawWidth) / 2),
        Math.floor((canvas.height - drawHeight) / 2),
        drawWidth,
        drawHeight,
      )
      stats.drawCalls += 1
    },
    dispose() {
      offscreen.width = 0
      offscreen.height = 0
    },
  }
}

function createWebGlRenderer(canvas: HTMLCanvasElement): Renderer | null {
  const context = canvas.getContext('webgl2', {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    // e2e 需要读取像素；MVP 不追求极限绘制性能
    preserveDrawingBuffer: true,
  })
  if (!context || context.isContextLost()) return null
  // 显式标注类型：闭包里需要非空 narrowing
  const gl: WebGL2RenderingContext = context

  let program: WebGLProgram
  try {
    program = link(gl)
  } catch {
    return null
  }
  const quad = gl.createBuffer()
  gl.bindBuffer(gl.ARRAY_BUFFER, quad)
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW)
  const positionLocation = gl.getAttribLocation(program, 'a_position')
  gl.enableVertexAttribArray(positionLocation)
  gl.vertexAttribPointer(positionLocation, 2, gl.FLOAT, false, 0, 0)

  const texture = gl.createTexture()
  gl.bindTexture(gl.TEXTURE_2D, texture)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)

  const stats: RendererStats = { scale: 1, backend: 'rgb565', drawCalls: 0 }
  let textureWidth = 0
  let textureHeight = 0
  let rgbaFallback = false

  function uploadRgb565(frame: FrameRef): void {
    // 关键：UNSIGNED_SHORT_5_6_5 要求视图类型是 Uint16Array。
    // 传 Uint8Array 时 WebGL2 只报一条 warning（INVALID_OPERATION），纹理会保持空白 → 黑屏。
    const u16 = new Uint16Array(
      frame.bytes.buffer,
      frame.bytes.byteOffset,
      Math.floor(frame.bytes.byteLength / 2),
    )
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, Math.floor(frame.pitch / 2))
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGB565,
      frame.width,
      frame.height,
      0,
      gl.RGB,
      gl.UNSIGNED_SHORT_5_6_5,
      u16,
    )
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0)
  }

  function uploadRgba(frame: FrameRef): void {
    const rgba = rgb565ToRgba(frame.bytes, frame.width, frame.height, frame.pitch)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, frame.width, frame.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, rgba)
  }

  function upload(frame: FrameRef): void {
    gl.bindTexture(gl.TEXTURE_2D, texture)
    if (frame.format === 2 && !rgbaFallback) {
      try {
        uploadRgb565(frame)
        stats.backend = 'rgb565'
      } catch {
        rgbaFallback = true
        uploadRgba(frame)
        stats.backend = 'rgba'
      }
      return
    }
    if (frame.format === 2) {
      uploadRgba(frame)
      stats.backend = 'rgba'
      return
    }
    // 其它格式（0RGB1555 / XRGB8888）：MVP 统一走 RGBA 转换路径的前身——直接上传原始宽度
    const bytesPerPixel = frame.format === 1 ? 4 : 2
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, Math.floor(frame.pitch / bytesPerPixel))
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      frame.format === 1 ? gl.RGBA8 : gl.RGB565,
      frame.width,
      frame.height,
      0,
      frame.format === 1 ? gl.RGBA : gl.RGB,
      frame.format === 1 ? gl.UNSIGNED_BYTE : gl.UNSIGNED_SHORT_5_6_5,
      frame.bytes,
    )
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0)
    stats.backend = frame.format === 1 ? 'rgba' : 'rgb565'
  }

  function resizeIfNeeded(): void {
    const dpr = Math.min(globalThis.devicePixelRatio ?? 1, 3)
    const cssWidth = canvas.clientWidth || canvas.width
    const cssHeight = canvas.clientHeight || canvas.height
    const width = Math.max(1, Math.round(cssWidth * dpr))
    const height = Math.max(1, Math.round(cssHeight * dpr))
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width
      canvas.height = height
    }
  }

  return {
    stats,

    resize() {
      resizeIfNeeded()
    },

    draw(frame) {
      resizeIfNeeded()
      if (textureWidth !== frame.width || textureHeight !== frame.height) {
        textureWidth = frame.width
        textureHeight = frame.height
      }
      upload(frame)

      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      gl.viewport(0, 0, canvas.width, canvas.height)
      gl.clearColor(0, 0, 0, 1)
      gl.clear(gl.COLOR_BUFFER_BIT)

      // 整数缩放（放不下时退化为等比缩放，避免裁切画面）
      const fitScale = Math.min(canvas.width / frame.width, canvas.height / frame.height)
      const scale = fitScale >= 1 ? Math.floor(fitScale) : fitScale
      const drawWidth = Math.round(frame.width * scale)
      const drawHeight = Math.round(frame.height * scale)
      const offsetX = Math.floor((canvas.width - drawWidth) / 2)
      const offsetY = Math.floor((canvas.height - drawHeight) / 2)
      stats.scale = scale

      gl.viewport(offsetX, offsetY, drawWidth, drawHeight)
      gl.useProgram(program)
      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D, texture)
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
      stats.drawCalls += 1
    },

    dispose() {
      gl.deleteTexture(texture)
      gl.deleteBuffer(quad)
      gl.deleteProgram(program)
    },
  }
}

/** 供 UI 展示：帧格式是否被渲染器原生支持 */
export function isNativeFormat(format: PixelFormat): boolean {
  return format === 2 || format === 1
}
