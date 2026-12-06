/**
 * v1.8 (Signature core) — aria2-compatible JSON-RPC server.
 *
 * Lets scripts and tools drive DOVIRA the way they drive aria2:
 * `aria2.addUri`, `tellStatus`, `pause`, `unpause`, `remove`,
 * `getGlobalStat`, `getVersion` (+ tellActive/tellWaiting and
 * system.multicall). GIDs are DOVIRA download ids.
 *
 * Security (this is a control surface, so it is strict):
 *  - OFF by default; binds 127.0.0.1 unless the user explicitly
 *    opts into LAN binding in Settings (with a warning).
 *  - Every call needs the per-install token: aria2 style
 *    (`token:<secret>` as params[0]) or `Authorization: Bearer`.
 *    Compared in constant time.
 *  - Rate limited (120 calls/min) so a leaked token cannot be
 *    brute-forced or used to flood the queue.
 *  - Web origins are rejected (a browser page must never drive
 *    downloads through a localhost RPC).
 *
 * The dispatch core (handleRpcBody) is pure over a queue port so it
 * is unit-tested without HTTP.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { timingSafeEqual } from 'node:crypto'

export interface RpcStatusShape {
  gid: string
  status: 'active' | 'waiting' | 'paused' | 'complete' | 'error' | 'removed'
  totalLength: number
  completedLength: number
  downloadSpeed: number
  files: { path: string; length: number }[]
  errorMessage?: string
}

export interface RpcAddOptions {
  dir?: string
  out?: string
  connections?: number
}

export interface RpcQueuePort {
  addUri(uris: string[], options: RpcAddOptions): Promise<string>
  tellStatus(gid: string): RpcStatusShape | null
  listActive(): RpcStatusShape[]
  listWaiting(): RpcStatusShape[]
  pause(gid: string): boolean
  unpause(gid: string): boolean
  remove(gid: string): boolean
  pauseAll(): void
  unpauseAll(): void
  globalStat(): { downloadSpeed: number; numActive: number; numWaiting: number; numStopped: number }
}

export interface RpcDeps {
  queue: RpcQueuePort
  token: string
  version: string
}

const MAX_BODY_BYTES = 256 * 1024
export const RPC_RATE_LIMIT = 120
export const RPC_RATE_WINDOW_MS = 60_000

/** Sliding-window rate limiter (per server instance). */
export class RateLimiter {
  private hits: number[] = []
  private limit: number
  private windowMs: number
  constructor(limit = RPC_RATE_LIMIT, windowMs = RPC_RATE_WINDOW_MS) {
    this.limit = limit
    this.windowMs = windowMs
  }
  allow(now: number): boolean {
    const cutoff = now - this.windowMs
    this.hits = this.hits.filter((t) => t > cutoff)
    if (this.hits.length >= this.limit) return false
    this.hits.push(now)
    return true
  }
}

function constantTimeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a)
  const bb = Buffer.from(b)
  if (ab.length !== bb.length) {
    // Still burn a compare so length leaks nothing useful.
    timingSafeEqual(ab, ab)
    return false
  }
  return timingSafeEqual(ab, bb)
}

interface RpcError {
  code: number
  message: string
}

function rpcError(code: number, message: string): RpcError {
  return { code, message }
}

function statusResult(s: RpcStatusShape): Record<string, unknown> {
  const out: Record<string, unknown> = {
    gid: s.gid,
    status: s.status,
    totalLength: String(Math.max(0, Math.floor(s.totalLength))),
    completedLength: String(Math.max(0, Math.floor(s.completedLength))),
    downloadSpeed: String(Math.max(0, Math.floor(s.downloadSpeed))),
    uploadLength: '0',
    uploadSpeed: '0',
    dir: '',
    files: s.files.map((f, i) => ({
      index: String(i + 1),
      path: f.path,
      length: String(Math.max(0, Math.floor(f.length))),
      completedLength: String(Math.max(0, Math.floor(s.completedLength))),
      selected: 'true',
      uris: []
    }))
  }
  if (s.errorMessage) out.errorMessage = s.errorMessage
  return out
}

function parseAddOptions(raw: unknown): RpcAddOptions {
  const out: RpcAddOptions = {}
  if (typeof raw !== 'object' || raw === null) return out
  const o = raw as Record<string, unknown>
  if (typeof o.dir === 'string' && o.dir) out.dir = o.dir
  if (typeof o.out === 'string' && o.out) out.out = o.out
  const conn = Number(o['max-connection-per-server'] ?? o.split)
  if (Number.isFinite(conn) && conn >= 1 && conn <= 64) out.connections = Math.floor(conn)
  return out
}

type Params = unknown[]

async function callMethod(
  method: string,
  params: Params,
  deps: RpcDeps
): Promise<{ result?: unknown; error?: RpcError }> {
  const q = deps.queue
  const gid = (p: Params): string => (typeof p[0] === 'string' ? p[0] : '')
  switch (method) {
    case 'aria2.addUri': {
      const uris = Array.isArray(params[0])
        ? params[0].filter((u): u is string => typeof u === 'string')
        : []
      if (uris.length === 0) return { error: rpcError(1, 'No URI given') }
      try {
        const id = await q.addUri(uris, parseAddOptions(params[1]))
        return { result: id }
      } catch (err) {
        return { error: rpcError(1, err instanceof Error ? err.message : 'addUri failed') }
      }
    }
    case 'aria2.tellStatus': {
      const s = q.tellStatus(gid(params))
      if (!s) return { error: rpcError(1, `GID ${gid(params)} is not found`) }
      return { result: statusResult(s) }
    }
    case 'aria2.tellActive':
      return { result: q.listActive().map(statusResult) }
    case 'aria2.tellWaiting': {
      const offset = Math.max(0, Math.floor(Number(params[0]) || 0))
      const num = Math.max(0, Math.floor(Number(params[1]) || 1000))
      return {
        result: q
          .listWaiting()
          .slice(offset, offset + num)
          .map(statusResult)
      }
    }
    case 'aria2.pause':
    case 'aria2.forcePause':
      return q.pause(gid(params))
        ? { result: 'OK' }
        : { error: rpcError(1, `GID ${gid(params)} is not found`) }
    case 'aria2.unpause':
      return q.unpause(gid(params))
        ? { result: 'OK' }
        : { error: rpcError(1, `GID ${gid(params)} is not found`) }
    case 'aria2.remove':
    case 'aria2.forceRemove':
      return q.remove(gid(params))
        ? { result: 'OK' }
        : { error: rpcError(1, `GID ${gid(params)} is not found`) }
    case 'aria2.pauseAll':
    case 'aria2.forcePauseAll':
      q.pauseAll()
      return { result: 'OK' }
    case 'aria2.unpauseAll':
      q.unpauseAll()
      return { result: 'OK' }
    case 'aria2.getGlobalStat': {
      const g = q.globalStat()
      return {
        result: {
          downloadSpeed: String(Math.max(0, Math.floor(g.downloadSpeed))),
          uploadSpeed: '0',
          numActive: String(g.numActive),
          numWaiting: String(g.numWaiting),
          numStopped: String(g.numStopped),
          numStoppedTotal: String(g.numStopped)
        }
      }
    }
    case 'aria2.getVersion':
      return {
        result: {
          version: deps.version,
          enabledFeatures: ['BitTorrent', 'Metalink', 'DOVIRA RPC']
        }
      }
    case 'aria2.getGlobalOption':
      return { result: { dir: '', 'max-concurrent-downloads': '5' } }
    case 'system.listMethods':
      return {
        result: [
          'aria2.addUri',
          'aria2.tellStatus',
          'aria2.tellActive',
          'aria2.tellWaiting',
          'aria2.pause',
          'aria2.forcePause',
          'aria2.unpause',
          'aria2.remove',
          'aria2.forceRemove',
          'aria2.pauseAll',
          'aria2.forcePauseAll',
          'aria2.unpauseAll',
          'aria2.getGlobalStat',
          'aria2.getVersion',
          'aria2.getGlobalOption',
          'system.multicall',
          'system.listMethods'
        ]
      }
    default:
      return { error: rpcError(-32601, `Method not found: ${method}`) }
  }
}

interface SingleResult {
  jsonrpc: '2.0'
  id: unknown
  result?: unknown
  error?: RpcError
}

/** Strip an aria2-style `token:` first param; returns [token|null, rest]. */
function extractToken(params: Params): [string | null, Params] {
  const first = params[0]
  if (typeof first === 'string' && first.startsWith('token:')) {
    return [first.slice('token:'.length), params.slice(1)]
  }
  return [null, params]
}

async function handleSingle(
  req: Record<string, unknown>,
  bearer: string | null,
  deps: RpcDeps
): Promise<SingleResult> {
  const id = req.id ?? null
  const method = typeof req.method === 'string' ? req.method : ''
  if (!method) return { jsonrpc: '2.0', id, error: rpcError(-32600, 'Invalid Request') }
  const params: Params = Array.isArray(req.params) ? (req.params as Params) : []

  if (method === 'system.multicall') {
    const calls = Array.isArray(params[0]) ? params[0] : []
    const results: unknown[] = []
    for (const call of calls) {
      if (typeof call !== 'object' || call === null) {
        results.push({ code: -32600, message: 'Invalid call' })
        continue
      }
      const c = call as Record<string, unknown>
      const inner: Params = Array.isArray(c.params) ? (c.params as Params) : []
      const [tok, rest] = extractToken(inner)
      const presented = tok ?? bearer
      if (!presented || !constantTimeEqual(presented, deps.token)) {
        results.push({ code: 1, message: 'Unauthorized' })
        continue
      }
      const r = await callMethod(typeof c.methodName === 'string' ? c.methodName : '', rest, deps)
      results.push(r.error ? r.error : [r.result])
    }
    return { jsonrpc: '2.0', id, result: results }
  }

  const [tok, rest] = extractToken(params)
  const presented = tok ?? bearer
  if (!presented || !constantTimeEqual(presented, deps.token)) {
    return { jsonrpc: '2.0', id, error: rpcError(1, 'Unauthorized') }
  }
  const r = await callMethod(method, rest, deps)
  return r.error ? { jsonrpc: '2.0', id, error: r.error } : { jsonrpc: '2.0', id, result: r.result }
}

/**
 * Handle one RPC request body (single object or batch array).
 * `bearer` is the Authorization: Bearer token, if present.
 */
export async function handleRpcBody(
  body: unknown,
  bearer: string | null,
  deps: RpcDeps
): Promise<unknown> {
  if (Array.isArray(body)) {
    const out: SingleResult[] = []
    for (const item of body) {
      if (typeof item === 'object' && item !== null) {
        out.push(await handleSingle(item as Record<string, unknown>, bearer, deps))
      }
    }
    return out
  }
  if (typeof body === 'object' && body !== null) {
    return handleSingle(body as Record<string, unknown>, bearer, deps)
  }
  return { jsonrpc: '2.0', id: null, error: rpcError(-32700, 'Parse error') }
}

export class RpcServer {
  private server: Server | null = null
  private limiter = new RateLimiter()
  port: number | null = null

  private deps: RpcDeps
  constructor(deps: RpcDeps) {
    this.deps = deps
  }

  /** Swap the token (after Regenerate) without restarting. */
  setToken(token: string): void {
    this.deps = { ...this.deps, token }
  }

  get running(): boolean {
    return this.server !== null
  }

  async start(basePort: number, host: string): Promise<number> {
    await this.stop()
    for (let attempt = 0; attempt < 10; attempt++) {
      const port = basePort + attempt
      const ok = await this.listenOnce(port, host)
      if (ok) {
        this.port = port
        return port
      }
    }
    throw new Error(`RPC server could not bind near port ${basePort}`)
  }

  private listenOnce(port: number, host: string): Promise<boolean> {
    return new Promise((resolve) => {
      const server = createServer((req, res) => {
        void this.handleHttp(req, res)
      })
      server.once('error', () => resolve(false))
      server.listen(port, host, () => {
        this.server = server
        resolve(true)
      })
    })
  }

  async stop(): Promise<void> {
    const server = this.server
    this.server = null
    this.port = null
    if (!server) return
    await new Promise<void>((resolve) => {
      server.close(() => resolve())
      // Do not let a hung keep-alive socket block shutdown.
      setTimeout(resolve, 500)
    })
  }

  private async handleHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const send = (status: number, payload: unknown): void => {
      const body = JSON.stringify(payload)
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(body)
    }
    if (req.method !== 'POST') {
      send(405, { jsonrpc: '2.0', id: null, error: rpcError(-32600, 'POST only') })
      return
    }
    // A browser page must never drive downloads through localhost RPC.
    const origin = req.headers.origin
    if (origin && /^https?:\/\//.test(origin)) {
      send(403, { jsonrpc: '2.0', id: null, error: rpcError(1, 'Forbidden origin') })
      return
    }
    if (!this.limiter.allow(Date.now())) {
      send(429, { jsonrpc: '2.0', id: null, error: rpcError(1, 'Rate limit exceeded') })
      return
    }
    const auth = req.headers.authorization
    const bearer =
      typeof auth === 'string' && auth.startsWith('Bearer ') ? auth.slice('Bearer '.length) : null
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of req) {
      size += (chunk as Buffer).length
      if (size > MAX_BODY_BYTES) {
        send(413, { jsonrpc: '2.0', id: null, error: rpcError(1, 'Body too large') })
        return
      }
      chunks.push(chunk as Buffer)
    }
    let body: unknown
    try {
      body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
    } catch {
      send(400, { jsonrpc: '2.0', id: null, error: rpcError(-32700, 'Parse error') })
      return
    }
    send(200, await handleRpcBody(body, bearer, this.deps))
  }
}
