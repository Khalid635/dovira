/**
 * v1.9 (LAN hostel cache) — the LAN HTTP server.
 *
 * Serves paired peers (HMAC-signed) and QR-share links (token).
 * Security rules, all enforced here:
 *  - Only private/loopback source IPs are answered at all.
 *  - Index/file endpoints require a paired peer's HMAC signature.
 *  - Files are addressed by SHA-256 content id — a request can
 *    never name a filesystem path (traversal is impossible by
 *    construction, not by filtering).
 *  - Browse lists (file names) are served only in 'browse'
 *    privacy mode; hash queries never reveal names.
 *  - Rate limits + a 2-stream concurrency cap keep a peer (or a
 *    leaked QR link) from flooding the machine.
 *  - Optional upload speed cap (Settings).
 *
 * The dispatch core (handleLanRequest) is pure over deps so it is
 * unit-tested without sockets; the HTTP layer only moves bytes.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { createReadStream, statSync } from 'node:fs'
import { RateLimiter } from '../rpcServer.ts'
import { verifyRequest, shareTokenHash, isValidShareToken } from './pairing.ts'
import { isPrivateIp, isValidContentId, parseRange, type ByteRange } from './netUtil.ts'
import type { LanIndex } from './indexStore.ts'

export interface LanFileDescriptor {
  absPath: string
  size: number
  name: string
  range: ByteRange | null
  /** True for QR-share downloads (Content-Disposition + count bump). */
  shareTokenHash?: string
}

export interface LanResponse {
  status: number
  json?: unknown
  file?: LanFileDescriptor
}

export interface PairInitRequest {
  instanceId: string
  displayName: string
  pubkey: string
  /** The initiator's LAN port (confirm/reject come back to it). */
  port: number
}

export interface LanServerDeps {
  index: LanIndex
  privacyMode: () => 'hash' | 'browse'
  /** Shared secret for a paired peer (null = not paired). */
  peerSecret: (instanceId: string) => Buffer | null
  instanceId: string
  displayName: () => string
  version: string
  /** Begin a pairing handshake; returns our pubkey + SAS, or an error code. */
  onPairInit: (req: PairInitRequest, remoteIp: string) => { pubkey: string; sas: string } | { error: string }
  /** The peer confirmed (signed with the derived secret). */
  onPairConfirm: (instanceId: string) => boolean
  /** The peer rejected the handshake (signed). */
  onPairReject: (instanceId: string) => boolean
  /** Secret for a pending (not yet paired) handshake, for confirm/reject. */
  pendingSecret: (instanceId: string) => Buffer | null
  /** Resolve a QR-share token hash to its file (null = dead link). */
  resolveShare: (tokenHash: string) => { absPath: string; size: number; name: string } | null
  /** A share download started (count it). */
  onShareDownload: (tokenHash: string) => void
  /** Any authenticated peer contact (last-seen bookkeeping). */
  onPeerContact: (instanceId: string, remoteIp: string) => void
  speedCapKBps: () => number
}

export interface LanRequest {
  method: string
  /** Path without query string. */
  path: string
  headers: Record<string, string | undefined>
  body: string
  remoteIp: string
}

const MAX_BODY_BYTES = 256 * 1024
export const LAN_MAX_STREAMS = 2

function err(status: number, code: string): LanResponse {
  return { status, json: { ok: false, error: code } }
}

function ok(json: unknown): LanResponse {
  return { status: 200, json: { ok: true, ...(json as Record<string, unknown>) } }
}

function parseJsonBody(body: string): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(body)
    return typeof v === 'object' && v !== null && !Array.isArray(v)
      ? (v as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

/**
 * Authenticate a signed peer request. Returns the peer instance id
 * or null. `allowPending` also accepts a pending handshake secret
 * (pair confirm/reject arrive before pairing completes).
 */
function authenticate(
  req: LanRequest,
  deps: LanServerDeps,
  now: number,
  allowPending: boolean
): string | null {
  const instanceId = req.headers['x-dovira-peer']
  const tsRaw = req.headers['x-dovira-ts']
  const sig = req.headers['x-dovira-sig']
  if (!instanceId || !tsRaw || !sig) return null
  if (!/^[A-Za-z0-9-]{8,64}$/.test(instanceId)) return null
  const secret = deps.peerSecret(instanceId) ?? (allowPending ? deps.pendingSecret(instanceId) : null)
  if (!secret) return null
  const ts = Number(tsRaw)
  if (!verifyRequest(secret, req.method, req.path, req.body, ts, sig, now)) return null
  return instanceId
}

function fileResponse(
  absPath: string,
  size: number,
  name: string,
  rangeHeader: string | undefined,
  shareTokenHash?: string
): LanResponse {
  const range = parseRange(rangeHeader, size)
  if (range === 'invalid') return err(416, 'range-not-satisfiable')
  return { status: range ? 206 : 200, file: { absPath, size, name, range, shareTokenHash } }
}

/** Pure request dispatch — every LAN endpoint in one place. */
export function handleLanRequest(req: LanRequest, deps: LanServerDeps, now: number): LanResponse {
  // Rule zero: the LAN server does not exist for public IPs.
  if (!isPrivateIp(req.remoteIp)) return err(403, 'forbidden')

  const { method, path } = req

  // --- discovery hello (what mDNS TXT already reveals, nothing more)
  if (method === 'GET' && path === '/lan/v1/hello') {
    return ok({ instanceId: deps.instanceId, displayName: deps.displayName(), version: deps.version })
  }

  // --- pairing handshake (init is unauthenticated by necessity —
  //     the SAS comparison is the authentication)
  if (method === 'POST' && path === '/lan/v1/pair/init') {
    const body = parseJsonBody(req.body)
    if (!body) return err(400, 'bad-request')
    const instanceId = typeof body.instanceId === 'string' ? body.instanceId : ''
    const displayName = typeof body.displayName === 'string' ? body.displayName.slice(0, 40) : ''
    const pubkey = typeof body.pubkey === 'string' ? body.pubkey : ''
    const port = typeof body.port === 'number' ? body.port : 0
    if (!/^[A-Za-z0-9-]{8,64}$/.test(instanceId) || !pubkey) return err(400, 'bad-request')
    if (!Number.isInteger(port) || port < 1 || port > 65535) return err(400, 'bad-request')
    if (instanceId === deps.instanceId) return err(400, 'self')
    const res = deps.onPairInit({ instanceId, displayName, pubkey, port }, req.remoteIp)
    if ('error' in res) return err(409, res.error)
    return ok({ instanceId: deps.instanceId, displayName: deps.displayName(), pubkey: res.pubkey, sas: res.sas })
  }
  if (method === 'POST' && (path === '/lan/v1/pair/confirm' || path === '/lan/v1/pair/reject')) {
    const peerId = authenticate(req, deps, now, true)
    if (!peerId) return err(401, 'unauthorized')
    const done = path.endsWith('confirm') ? deps.onPairConfirm(peerId) : deps.onPairReject(peerId)
    return done ? ok({}) : err(409, 'no-pending-pair')
  }

  // --- QR share download (token auth, no pairing)
  if (method === 'GET' && path.startsWith('/share/')) {
    const token = path.slice('/share/'.length)
    if (!isValidShareToken(token)) return err(404, 'not-found')
    const tokenHash = shareTokenHash(token)
    const file = deps.resolveShare(tokenHash)
    if (!file) return err(404, 'not-found')
    return fileResponse(file.absPath, file.size, file.name, req.headers['range'], tokenHash)
  }

  // --- everything below needs a paired peer's signature
  const peerId = authenticate(req, deps, now, false)
  if (!peerId) return err(401, 'unauthorized')
  deps.onPeerContact(peerId, req.remoteIp)

  if (method === 'POST' && path === '/lan/v1/index/query') {
    const body = parseJsonBody(req.body)
    if (!body || !Array.isArray(body.hashes)) return err(400, 'bad-request')
    const hashes = body.hashes.filter((h): h is string => typeof h === 'string')
    return ok({ found: deps.index.queryHashes(hashes) })
  }

  if (method === 'POST' && path === '/lan/v1/index/torrent') {
    const body = parseJsonBody(req.body)
    if (!body || typeof body.infohash !== 'string' || !Array.isArray(body.files)) {
      return err(400, 'bad-request')
    }
    const files = body.files
      .filter(
        (f): f is { path: string; size: number } =>
          typeof f === 'object' &&
          f !== null &&
          typeof (f as { path?: unknown }).path === 'string' &&
          typeof (f as { size?: unknown }).size === 'number'
      )
      .map((f) => ({ path: f.path.slice(0, 512), size: f.size }))
    return ok({ files: deps.index.queryTorrent(body.infohash, files) })
  }

  if (method === 'GET' && path === '/lan/v1/index/list') {
    if (deps.privacyMode() !== 'browse') return err(403, 'browse-disabled')
    return ok({ entries: deps.index.browseList() })
  }

  if (method === 'GET' && path.startsWith('/lan/v1/file/')) {
    const contentId = path.slice('/lan/v1/file/'.length)
    if (!isValidContentId(contentId)) return err(404, 'not-found')
    const file = deps.index.resolveFile(contentId)
    if (!file) return err(404, 'not-found')
    return fileResponse(file.absPath, file.size, file.name, req.headers['range'])
  }

  return err(404, 'not-found')
}

export class LanServer {
  private servers: Server[] = []
  private limiter = new RateLimiter(240, 60_000)
  private shareLimiter = new RateLimiter(30, 60_000)
  private activeStreams = 0
  port: number | null = null

  private deps: LanServerDeps
  constructor(deps: LanServerDeps) {
    this.deps = deps
  }

  get running(): boolean {
    return this.servers.length > 0
  }

  /**
   * Bind on every given private address (same port). Tries
   * basePort..basePort+9 until one binds on all addresses.
   */
  async start(basePort: number, addresses: string[]): Promise<number> {
    await this.stop()
    for (let attempt = 0; attempt < 10; attempt++) {
      const port = basePort + attempt
      const bound: Server[] = []
      let allOk = true
      for (const addr of addresses) {
        const server = await this.listenOnce(port, addr)
        if (!server) {
          allOk = false
          break
        }
        bound.push(server)
      }
      if (allOk && bound.length > 0) {
        this.servers = bound
        this.port = port
        return port
      }
      for (const s of bound) s.close()
    }
    throw new Error(`LAN server could not bind near port ${basePort}`)
  }

  private listenOnce(port: number, host: string): Promise<Server | null> {
    return new Promise((resolve) => {
      const server = createServer((req, res) => {
        void this.handleHttp(req, res)
      })
      server.once('error', () => resolve(null))
      server.listen(port, host, () => resolve(server))
    })
  }

  async stop(): Promise<void> {
    const servers = this.servers
    this.servers = []
    this.port = null
    await Promise.all(
      servers.map(
        (s) =>
          new Promise<void>((resolve) => {
            s.close(() => resolve())
            setTimeout(resolve, 500)
          })
      )
    )
  }

  private async handleHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const sendJson = (status: number, payload: unknown): void => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(payload))
    }
    const remoteIp = req.socket.remoteAddress ?? ''
    const url = new URL(req.url ?? '/', 'http://lan.local')
    const isShare = url.pathname.startsWith('/share/')
    const limiter = isShare ? this.shareLimiter : this.limiter
    if (!limiter.allow(Date.now())) {
      sendJson(429, { ok: false, error: 'rate-limited' })
      return
    }
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of req) {
      size += (chunk as Buffer).length
      if (size > MAX_BODY_BYTES) {
        sendJson(413, { ok: false, error: 'body-too-large' })
        return
      }
      chunks.push(chunk as Buffer)
    }
    const headers: Record<string, string | undefined> = {}
    for (const [k, v] of Object.entries(req.headers)) {
      headers[k.toLowerCase()] = Array.isArray(v) ? v[0] : v
    }
    const result = handleLanRequest(
      {
        method: req.method ?? 'GET',
        path: url.pathname,
        headers,
        body: Buffer.concat(chunks).toString('utf8'),
        remoteIp
      },
      this.deps,
      Date.now()
    )
    if (!result.file) {
      sendJson(result.status, result.json ?? { ok: false, error: 'unknown' })
      return
    }
    // File streaming with the concurrency cap.
    if (this.activeStreams >= LAN_MAX_STREAMS) {
      sendJson(429, { ok: false, error: 'busy' })
      return
    }
    const file = result.file
    let actualSize: number
    try {
      actualSize = statSync(file.absPath).size
    } catch {
      sendJson(404, { ok: false, error: 'not-found' })
      return
    }
    const range = file.range
    const start = range?.start ?? 0
    const end = range ? Math.min(range.end, actualSize - 1) : actualSize - 1
    if (actualSize === 0 || start > end) {
      // Zero-byte files still download as an empty body.
      res.writeHead(200, { 'Content-Length': '0' })
      res.end()
      return
    }
    this.activeStreams++
    if (file.shareTokenHash) this.deps.onShareDownload(file.shareTokenHash)
    const disposition = file.shareTokenHash
      ? `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`
      : undefined
    res.writeHead(range ? 206 : 200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(end - start + 1),
      'Accept-Ranges': 'bytes',
      ...(range ? { 'Content-Range': `bytes ${start}-${end}/${actualSize}` } : {}),
      ...(disposition ? { 'Content-Disposition': disposition } : {})
    })
    const stream = createReadStream(file.absPath, { start, end, highWaterMark: 256 * 1024 })
    const capBps = this.deps.speedCapKBps() * 1024
    let sent = 0
    let capPaused = false
    const startedAt = Date.now()
    stream.on('data', (chunk: string | Buffer) => {
      sent += chunk.length
      if (!res.write(chunk)) stream.pause()
      if (capBps > 0) {
        const elapsed = (Date.now() - startedAt) / 1000
        const allowed = capBps * elapsed
        if (sent > allowed) {
          capPaused = true
          stream.pause()
          const waitMs = Math.min(1000, ((sent - allowed) / capBps) * 1000)
          setTimeout(() => {
            capPaused = false
            stream.resume()
          }, waitMs)
        }
      }
    })
    res.on('drain', () => {
      if (!capPaused) stream.resume()
    })
    const done = (): void => {
      this.activeStreams = Math.max(0, this.activeStreams - 1)
    }
    stream.on('end', () => {
      res.end()
      done()
    })
    stream.on('error', () => {
      res.destroy()
      done()
    })
    res.on('close', () => {
      stream.destroy()
      done()
    })
  }
}
