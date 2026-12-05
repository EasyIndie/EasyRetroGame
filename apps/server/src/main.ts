/**
 * 唯一的服务进程：静态站点 + 信令，同一个端口、同一个进程。
 *
 * 之前跑起来要三个东西：vite dev（5173）、vite preview（4173）、信令服务（8787），
 * 端口各管各的，还得靠 vite 的 `/signal` 代理把它们连起来 —— 换台机器就忘配代理。
 *
 * 现在只有这一个入口（`pnpm serve`）：
 *
 *   https://<本机 IP>:4173/            前端（apps/web/dist）
 *   wss://<本机 IP>:4173/signal        信令（同源，不需要代理）
 *
 * 为什么必须是 HTTPS：ROM 指纹用 Web Crypto、音频用 AudioWorklet，二者都要求安全上下文；
 * http://192.168.x.x 下会退化成"ROM 校验失败 / 没有声音"。
 * 证书：默认自签（自动生成并缓存到 `.erg/`），首次访问点一次"继续访问"；
 * 需要正式证书就设 `ERG_TLS_CERT` / `ERG_TLS_KEY`。
 *
 * 约束（ADR 0003 不变）：本进程**永不接触 ROM 内容**，只做房间与信令转发。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { createServer as createHttpsServer } from 'node:https'
import { hostname, networkInterfaces } from 'node:os'
import { createHash } from 'node:crypto'
import { isIP } from 'node:net'
import { gzipSync } from 'node:zlib'
import { dirname, extname, join, normalize, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createSignalingServer, type SignalingServer } from './signaling.ts'
import { createStunServer, type StunServer } from './stun.ts'
import { createTurnCredentialIssuer, type TurnCredentialIssuer } from './turn-credentials.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '../../..')
const DIST = process.env.ERG_WEB_DIST ?? join(ROOT, 'apps/web/dist')
const CERT_DIR = join(ROOT, '.erg')

/**
 * 两种运行形态：
 *   - 默认（`pnpm serve`）：HTTPS 静态站 + 信令，单进程单端口（ER G_PORT，默认 4173）；
 *   - `ERG_SIGNAL_ONLY=1`（`pnpm --filter @erg/server dev`）：只起信令，给 Vite dev 的
 *     `/signal` 代理转发用（默认 8787）。开发时页面走 Vite HMR，信令走这里。
 */
const signalOnly = process.env.ERG_SIGNAL_ONLY === '1'
const port = Number(process.env.ERG_PORT ?? (signalOnly ? 8787 : 4173))
/**
 * NAS 部署常见形态：NAS 自带 HTTPS 反向代理（Synology/QNAP/nginx）负责证书，
 * 本进程只监听回环 HTTP。页面仍是 HTTPS，Web Crypto / AudioWorklet 的安全上下文成立。
 */
const httpMode = process.env.ERG_HTTP === '1'
const bindHost = process.env.ERG_HOST ?? '0.0.0.0'
const startedAt = Date.now()

/**
 * 局域网 STUN：只做地址反射，不转发游戏数据。
 *
 * 默认开启，监听 0.0.0.0:3478；即使 HTTP 只绑回环，STUN 也必须绑所有网卡，
 * 否则局域网里的另一台设备无法访问。用 `ERG_STUN=0` 关闭，
 * `ERG_STUN_PORT` 可改端口（前端默认使用 3478，改端口需要同时改前端配置）。
 */
const stunEnabled = process.env.ERG_STUN !== '0'
const stunPort = Number(process.env.ERG_STUN_PORT ?? 3478)
const stunHost = process.env.ERG_STUN_HOST ?? '0.0.0.0'
let stunServer: StunServer | undefined

/**
 * TURN 短时凭证：只有 ERG_TURN_SECRET 与 ERG_TURN_URLS 同时配置时才开启 /turn-cred。
 * secret 是 coturn 的 `static-auth-secret`；urls 是浏览器可访问的 TURN 地址（逗号分隔）。
 */
const turnSecret = process.env.ERG_TURN_SECRET?.trim() ?? ''
const turnUrls = (process.env.ERG_TURN_URLS ?? '')
  .split(',')
  .map((value) => value.trim())
  .filter(Boolean)
const turnTtlMs = Number(process.env.ERG_TURN_TTL_MS ?? 3_600_000)
const turnIssuer: TurnCredentialIssuer | undefined = turnSecret
  ? createTurnCredentialIssuer(turnSecret)
  : undefined

async function startStunIfEnabled(): Promise<void> {
  if (!stunEnabled) return
  if (!Number.isInteger(stunPort) || stunPort < 0 || stunPort > 65535) {
    console.warn(`[stun] 忽略非法端口 ERG_STUN_PORT=${process.env.ERG_STUN_PORT ?? ''}`)
    return
  }
  try {
    stunServer = await createStunServer({
      port: stunPort,
      host: stunHost,
      onLog: (event, detail) => {
        if (event === 'stun.socket_error') return
        console.info(`[stun] ${event}`, detail ?? '')
      },
    })
    console.info(`  STUN：   udp://${stunHost}:${stunServer.port}（局域网地址反射）`)
  } catch (cause) {
    // 端口被占用时不能拖垮页面/信令；P2P 会自动退回原来的 STUN/mDNS 候选。
    console.warn(
      `[stun] 启动失败，联机继续使用其他 ICE 候选：${cause instanceof Error ? cause.message : String(cause)}`,
    )
  }
}

/** 静态资源类型表（够用即可：不引入 mime 依赖） */
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.nes': 'application/octet-stream',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
}

/** 值得 gzip 的类型（wasm/nes 已是压缩格式，再压基本无收益） */
const COMPRESSIBLE = new Set(['.js', '.mjs', '.css', '.html', '.json', '.svg', '.txt', '.map'])

function lanAddresses(): string[] {
  const addresses = new Set<string>()
  for (const list of Object.values(networkInterfaces())) {
    for (const item of list ?? []) {
      if (item.family === 'IPv4' && !item.internal) addresses.add(item.address)
    }
  }
  return [...addresses]
}

function lanAddress(): string {
  return lanAddresses()[0] ?? '127.0.0.1'
}

/** 自签证书 SAN：所有局域网 IPv4 + 主机名 + ERG_TLS_SAN（逗号分隔的域名/IP） */
function certificateAltNames(): string[] {
  const names = new Set(['DNS:localhost', 'IP:127.0.0.1'])
  const host = hostname()
  if (host) names.add(`DNS:${host}`)
  for (const address of lanAddresses()) names.add(`IP:${address}`)
  for (const raw of (process.env.ERG_TLS_SAN ?? '').split(',')) {
    const value = raw.trim()
    if (!value) continue
    if (/^(DNS|IP):/i.test(value)) names.add(value)
    else names.add(isIP(value) ? `IP:${value}` : `DNS:${value}`)
  }
  return [...names]
}

/**
 * 自签证书：第一次启动时用 openssl 生成，之后复用。
 * 换机器/换网段访问时浏览器会再警告一次（IP 变了 SAN 不匹配），重新删掉 `.erg/` 即可。
 */
function ensureCert(): { cert: Buffer; key: Buffer } {
  const explicitCert = process.env.ERG_TLS_CERT
  const explicitKey = process.env.ERG_TLS_KEY
  if (explicitCert && explicitKey) {
    return { cert: readFileBuffer(explicitCert), key: readFileBuffer(explicitKey) }
  }

  const certPath = join(CERT_DIR, 'cert.pem')
  const keyPath = join(CERT_DIR, 'key.pem')
  if (!existsSync(certPath) || !existsSync(keyPath)) {
    mkdirSync(CERT_DIR, { recursive: true })
    try {
      execFileSync(
        'openssl',
        [
          'req',
          '-x509',
          '-newkey',
          'rsa:2048',
          '-nodes',
          '-keyout',
          keyPath,
          '-out',
          certPath,
          '-days',
          '365',
          '-subj',
          '/CN=EasyRetroGame',
          '-addext',
          `subjectAltName=${certificateAltNames().join(',')}`,
        ],
        { stdio: 'ignore' },
      )
    } catch (cause) {
      console.error('生成自签证书失败（需要 openssl）。可以改用正式证书：ERG_TLS_CERT / ERG_TLS_KEY')
      throw cause
    }
  }
  return { cert: readFileBuffer(certPath), key: readFileBuffer(keyPath) }
}

function readFileBuffer(path: string): Buffer {
  // 小文件，同步读一次即可（只在启动时发生）
  return readFileSync(path)
}

interface CachedAsset {
  mtimeMs: number
  size: number
  body: Buffer
  etag: string
  gzip?: Buffer
  gzipEtag?: string
}

/**
 * 静态产物缓存。
 *
 * 之前的实现每次请求都 `readFileSync + sha1 + gzipSync`：单进程里这是同步阻塞，
 * 一次 377KB 的 JS 压缩就能把所有 WebSocket 转发卡住。产物是构建期固定的，
 * 按 (mtime, size) 缓存即可，发版重建后自动失效。
 */
const assetCache = new Map<string, CachedAsset>()

function loadAsset(filePath: string, compressible: boolean): CachedAsset {
  const stats = statSync(filePath)
  const cached = assetCache.get(filePath)
  if (cached && cached.mtimeMs === stats.mtimeMs && cached.size === stats.size) return cached
  const body = readFileSync(filePath)
  const etag = `"${createHash('sha1').update(body).digest('base64').slice(0, 20)}"`
  const entry: CachedAsset = { mtimeMs: stats.mtimeMs, size: stats.size, body, etag }
  // 压缩只在第一次被请求时做一次（wasm/nes 不压缩，compressible=false 时直接跳过）
  if (compressible) {
    const gzip = gzipSync(body, { level: 6 })
    entry.gzip = gzip
    entry.gzipEtag = `${etag.slice(0, -1)}-gz"`
  }
  assetCache.set(filePath, entry)
  return entry
}

if (signalOnly) {
  await startStunIfEnabled()
  const signalingOnly = await createSignalingServer({
    port,
    host: bindHost,
    onLog: (event, detail) => {
      if (event === 'socket.error') return
      console.info(`[signal] ${event}`, detail ?? '')
    },
  })
  console.info(`[signal] 只起信令：ws://${bindHost}:${signalingOnly.port}（开发时页面用 pnpm dev）`)
  const stop = async (): Promise<void> => {
    await signalingOnly.close()
    await stunServer?.close()
    process.exit(0)
  }
  process.on('SIGINT', () => void stop())
  process.on('SIGTERM', () => void stop())
} else {
  await startUnified()
}

async function startUnified(): Promise<void> {
  if (!existsSync(join(DIST, 'index.html'))) {
    console.error(
      `缺少前端产物：${DIST}\n先执行 pnpm --filter @erg/web build（或直接用 pnpm serve，它会先构建）`,
    )
    process.exit(1)
  }

  /** 由下面的 startUnified 初始化；`/metrics` 在信令就绪前短暂拿不到 */
  const signalingRef: { current: SignalingServer | undefined } = { current: undefined }

  const requestHandler = (request: IncomingMessage, response: ServerResponse): void => {
    const send404 = () => {
      response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      response.end('Not Found')
    }

    // 畸形 URL（例如 `/%E0%A4%A`）会让 decodeURIComponent 抛错。
    // 这里不接住的话，一个普通 GET 就能把整个服务进程打挂 —— 单进程部署等于全站下线。
    let pathname: string
    try {
      pathname = decodeURIComponent(new URL(request.url ?? '/', 'https://placeholder').pathname)
    } catch {
      response.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
      response.end('Bad Request')
      return
    }

    // 聚合运行指标：给外部探针/看板使用。只暴露计数，不含房间码、peerId 或 ROM 指纹。
    if (pathname === '/metrics') {
      const stats = signalingRef.current?.stats()
      if (!stats) {
        response.writeHead(503, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
        })
        response.end(JSON.stringify({ ok: false, error: 'signaling starting' }))
        return
      }
      response.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      })
      response.end(JSON.stringify({ ok: true, mode: httpMode ? 'http' : 'https', ...stats }))
      return
    }

    // 健康检查：给 NAS 反向代理 / systemd / 监控用（不参与 SPA 回退）
    if (pathname === '/healthz') {
      response.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      })
      response.end(
        JSON.stringify({
          ok: true,
          mode: httpMode ? 'http' : 'https',
          uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
        }),
      )
      return
    }

    // TURN 短时凭证：给前端 ICE 配置用的短时口令（coturn use-auth-secret）。
    // 只签发带时效的口令，不含房间/用户身份；未配置 TURN 时返回 404（前端按"无 TURN"处理）。
    if (pathname === '/turn-cred') {
      if (!turnIssuer || turnUrls.length === 0) {
        response.writeHead(404, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
        })
        response.end(JSON.stringify({ ok: false, error: 'TURN not configured' }))
        return
      }
      const { username, credential, expiresAt } = turnIssuer.issue('erg', turnTtlMs)
      response.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      })
      response.end(
        JSON.stringify({
          ok: true,
          urls: turnUrls,
          username,
          credential,
          ttl: turnTtlMs,
          expiresAt,
        }),
      )
      return
    }

    // 规范化路径，杜绝 `..` 穿越到 dist 之外
    const relative = normalize(pathname).replace(/^([/\\])+/, '')
    let filePath = join(DIST, relative)
    if (!filePath.startsWith(DIST)) return send404()

    if (existsSync(filePath) && statSync(filePath).isDirectory()) filePath = join(filePath, 'index.html')

    // SPA 回退：非资源路径一律给 index.html（?room= / ?game= 都由前端路由）
    if (!existsSync(filePath)) {
      if (extname(filePath)) return send404()
      filePath = join(DIST, 'index.html')
    }

    const ext = extname(filePath)
    const immutable = pathname.startsWith('/assets/')
    const compressible = COMPRESSIBLE.has(ext)
    let asset: CachedAsset
    try {
      asset = loadAsset(filePath, compressible)
    } catch {
      return send404()
    }
    const accepts = String(request.headers['accept-encoding'] ?? '')
    const useGzip = compressible && asset.gzip !== undefined && /\bgzip\b/.test(accepts)

    const headers: Record<string, string> = {
      'content-type': MIME[ext] ?? 'application/octet-stream',
      // 带 hash 的产物可以长缓存；入口页必须每次校验（配合下面的 ETag → 304）
      'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
      etag: useGzip ? (asset.gzipEtag ?? asset.etag) : asset.etag,
      // 内核是 wasm，跨源隔离能省掉 SharedArrayBuffer 的兼容麻烦
      'cross-origin-opener-policy': 'same-origin',
      'cross-origin-embedder-policy': 'require-corp',
      'cross-origin-resource-policy': 'cross-origin',
      // 不乱猜类型：/games/*.nes 之类必须是下载/字节流，不能被执行成脚本
      'x-content-type-options': 'nosniff',
    }
    if (asset.gzip) headers['vary'] = 'accept-encoding'

    /**
     * 二次访问直接 304。
     *
     * 必须同时接受「未压缩」与「-gz」两种 etag：浏览器发的是它上次收到的那个，
     * 只比 `etag` 会让所有现代浏览器（都带 Accept-Encoding: gzip）永远拿不到 304。
     */
    const ifNoneMatch = request.headers['if-none-match']
    if (ifNoneMatch && (ifNoneMatch === asset.etag || ifNoneMatch === asset.gzipEtag)) {
      response.writeHead(304, headers)
      response.end()
      return
    }

    const payload = useGzip ? (asset.gzip ?? asset.body) : asset.body
    if (useGzip) headers['content-encoding'] = 'gzip'
    headers['content-length'] = String(payload.byteLength)
    response.writeHead(200, headers)
    response.end(payload)
  }

  const tls = httpMode ? undefined : ensureCert()
  const server = tls
    ? createHttpsServer({ cert: tls.cert, key: tls.key }, requestHandler)
    : createHttpServer(requestHandler)

  await startStunIfEnabled()
  const signaling = await createSignalingServer({
    port,
    attachTo: server,
    path: '/signal',
    onLog: (event, detail) => {
      if (event === 'socket.error') return
      console.info(`[signal] ${event}`, detail ?? '')
    },
  })

  signalingRef.current = signaling

  await new Promise<void>((done, fail) => {
    server.once('error', fail)
    server.listen(port, bindHost, () => done())
  })

  const scheme = httpMode ? 'http' : 'https'
  const wsScheme = httpMode ? 'ws' : 'wss'
  console.info('')
  console.info(`  EasyRetroGame 已启动（单进程：页面 + 信令，监听 ${bindHost}:${port}）`)
  if (httpMode) {
    console.info(`  HTTP 上游： ${scheme}://127.0.0.1:${port}/`)
    console.info('  反向代理模式：请让 NAS 的 HTTPS/WSS 反向代理转发到这个端口（/ 与 /signal）')
  } else {
    console.info(`  本机：   ${scheme}://localhost:${port}/`)
    for (const ip of lanAddresses()) console.info(`  局域网： ${scheme}://${ip}:${port}/`)
    console.info(`  信令：   ${wsScheme}://${lanAddress()}:${port}/signal`)
  }
  console.info(`  健康检查：${scheme}://127.0.0.1:${port}/healthz`)
  if (turnIssuer && turnUrls.length > 0) {
    console.info(`  TURN：    ${turnUrls.join(' ')}（短时凭证，TTL ${Math.round(turnTtlMs / 1000)}s）`)
  }
  console.info('')

  let stopping = false
  const shutdown = async (): Promise<void> => {
    if (stopping) return
    stopping = true
    await signaling.close()
    await stunServer?.close()
    server.close(() => process.exit(0))
    // 兜底：连接迟迟不断开也要退出
    setTimeout(() => process.exit(0), 1500).unref()
  }
  process.on('SIGINT', () => void shutdown())
  process.on('SIGTERM', () => void shutdown())
}
