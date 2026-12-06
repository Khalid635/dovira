/**
 * v1.9 (LAN hostel cache) — client side: signed peer requests and
 * the resumable LAN fetch.
 *
 * The fetch writes straight to the destination file (append mode),
 * so a pause/kill mid-transfer resumes with a Range request from
 * the bytes already on disk — the same contract aria2 gives us.
 * The caller verifies SHA-256 after completion; a mismatch means
 * the partial file is discarded and the download falls back to
 * the internet (queue.ts owns that decision).
 */
import { createWriteStream, existsSync, mkdirSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import { Readable } from 'node:stream'
import { signRequest } from './pairing.ts'
import type { LanBrowseEntry, LanFetchFile } from '../types.ts'

export interface LanPeerEndpoint {
  instanceId: string
  host: string
  port: number
}

export interface LanHello {
  instanceId: string
  displayName: string
  version: string
}

function baseUrl(peer: LanPeerEndpoint): string {
  return `http://${peer.host}:${peer.port}`
}

function signedHeaders(
  selfId: string,
  secret: Buffer,
  method: string,
  path: string,
  body: string
): Record<string, string> {
  const ts = Date.now()
  return {
    'x-dovira-peer': selfId,
    'x-dovira-ts': String(ts),
    'x-dovira-sig': signRequest(secret, method, path, body, ts)
  }
}

async function signedJson<T>(
  peer: LanPeerEndpoint,
  selfId: string,
  secret: Buffer,
  method: string,
  path: string,
  bodyObj?: unknown,
  timeoutMs = 10_000
): Promise<T | null> {
  const body = bodyObj === undefined ? '' : JSON.stringify(bodyObj)
  try {
    const res = await fetch(`${baseUrl(peer)}${path}`, {
      method,
      headers: {
        ...signedHeaders(selfId, secret, method, path, body),
        ...(body ? { 'Content-Type': 'application/json' } : {})
      },
      body: body || undefined,
      signal: AbortSignal.timeout(timeoutMs)
    })
    if (!res.ok) return null
    const json = (await res.json()) as { ok?: boolean } & T
    return json.ok ? json : null
  } catch {
    return null
  }
}

/** Unauthenticated hello — who is at this address? */
export async function lanHello(host: string, port: number): Promise<LanHello | null> {
  try {
    const res = await fetch(`http://${host}:${port}/lan/v1/hello`, {
      signal: AbortSignal.timeout(5000)
    })
    if (!res.ok) return null
    const json = (await res.json()) as Partial<LanHello> & { ok?: boolean }
    if (!json.ok || typeof json.instanceId !== 'string') return null
    return {
      instanceId: json.instanceId,
      displayName: typeof json.displayName === 'string' ? json.displayName : '',
      version: typeof json.version === 'string' ? json.version : ''
    }
  } catch {
    return null
  }
}

export interface PairInitResult {
  instanceId: string
  displayName: string
  pubkey: string
  sas: string
}

export async function lanPairInit(
  host: string,
  port: number,
  self: { instanceId: string; displayName: string; pubkey: string; port: number }
): Promise<PairInitResult | null> {
  try {
    const res = await fetch(`http://${host}:${port}/lan/v1/pair/init`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(self),
      signal: AbortSignal.timeout(10_000)
    })
    if (!res.ok) return null
    const json = (await res.json()) as Partial<PairInitResult> & { ok?: boolean }
    if (!json.ok || typeof json.pubkey !== 'string' || typeof json.sas !== 'string') return null
    return {
      instanceId: typeof json.instanceId === 'string' ? json.instanceId : '',
      displayName: typeof json.displayName === 'string' ? json.displayName : '',
      pubkey: json.pubkey,
      sas: json.sas
    }
  } catch {
    return null
  }
}

export async function lanPairConfirm(
  peer: LanPeerEndpoint,
  selfId: string,
  secret: Buffer
): Promise<boolean> {
  const res = await signedJson(peer, selfId, secret, 'POST', '/lan/v1/pair/confirm')
  return res !== null
}

export async function lanPairReject(
  peer: LanPeerEndpoint,
  selfId: string,
  secret: Buffer
): Promise<boolean> {
  const res = await signedJson(peer, selfId, secret, 'POST', '/lan/v1/pair/reject')
  return res !== null
}

export async function lanQueryHashes(
  peer: LanPeerEndpoint,
  selfId: string,
  secret: Buffer,
  hashes: string[]
): Promise<{ sha256: string; size: number }[]> {
  const res = await signedJson<{ found: { sha256: string; size: number }[] }>(
    peer,
    selfId,
    secret,
    'POST',
    '/lan/v1/index/query',
    { hashes }
  )
  return res?.found ?? []
}

export async function lanQueryTorrent(
  peer: LanPeerEndpoint,
  selfId: string,
  secret: Buffer,
  infohash: string,
  files: { path: string; size: number }[]
): Promise<LanFetchFile[]> {
  const res = await signedJson<{ files: LanFetchFile[] }>(
    peer,
    selfId,
    secret,
    'POST',
    '/lan/v1/index/torrent',
    { infohash, files }
  )
  return res?.files ?? []
}

export async function lanBrowse(
  peer: LanPeerEndpoint,
  selfId: string,
  secret: Buffer
): Promise<LanBrowseEntry[] | null> {
  const res = await signedJson<{ entries: LanBrowseEntry[] }>(
    peer,
    selfId,
    secret,
    'GET',
    '/lan/v1/index/list'
  )
  return res?.entries ?? null
}

export interface LanFetchOpts {
  /** Called with total bytes on disk so far (resumed prefix included). */
  onProgress: (doneBytes: number, speedBps: number) => void
  signal: AbortSignal
  /** Client-side speed cap in bytes/sec (0 = unlimited). */
  speedCapBps: number
}

export interface LanFetchResult {
  ok: boolean
  /** Bytes on disk when the fetch ended. */
  doneBytes: number
  /** 'aborted' | 'http-<status>' | 'network' | 'size-mismatch' */
  error?: string
}

/**
 * Fetch one file from a peer into destPath, resuming from whatever
 * is already there. A 200 answer to a Range request means the
 * server ignored the range — the file restarts from zero (the
 * partial prefix cannot be trusted to align).
 */
export async function lanFetchFile(
  peer: LanPeerEndpoint,
  selfId: string,
  secret: Buffer,
  sha256: string,
  expectedSize: number,
  destPath: string,
  opts: LanFetchOpts
): Promise<LanFetchResult> {
  mkdirSync(dirname(destPath), { recursive: true })
  let existing = 0
  try {
    if (existsSync(destPath)) existing = statSync(destPath).size
  } catch {
    existing = 0
  }
  if (existing > expectedSize) existing = 0 // stale garbage — restart
  if (existing === expectedSize && expectedSize > 0) {
    return { ok: true, doneBytes: existing }
  }
  const path = `/lan/v1/file/${sha256}`
  const headers: Record<string, string> = signedHeaders(selfId, secret, 'GET', path, '')
  if (existing > 0) headers['Range'] = `bytes=${existing}-`
  let res: Response
  try {
    res = await fetch(`${baseUrl(peer)}${path}`, { headers, signal: opts.signal })
  } catch (err) {
    const aborted = opts.signal.aborted || (err as Error).name === 'AbortError'
    return { ok: false, doneBytes: existing, error: aborted ? 'aborted' : 'network' }
  }
  if (res.status !== 200 && res.status !== 206) {
    return { ok: false, doneBytes: existing, error: `http-${res.status}` }
  }
  const append = res.status === 206 && existing > 0
  if (!append) existing = 0
  if (!res.body) return { ok: false, doneBytes: existing, error: 'network' }

  const out = createWriteStream(destPath, { flags: append ? 'a' : 'w' })
  let done = existing
  const startedAt = Date.now()
  let lastReportAt = 0
  let lastReportBytes = done
  try {
    const nodeStream = Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0])
    for await (const chunk of nodeStream) {
      if (opts.signal.aborted) throw new Error('aborted')
      const buf = chunk as Buffer
      if (!out.write(buf)) {
        await new Promise<void>((resolve) => out.once('drain', resolve))
      }
      done += buf.length
      const now = Date.now()
      if (now - lastReportAt >= 400) {
        const dt = (now - lastReportAt) / 1000
        const speed = dt > 0 ? (done - lastReportBytes) / dt : 0
        opts.onProgress(done, Math.round(speed))
        lastReportAt = now
        lastReportBytes = done
      }
      if (opts.speedCapBps > 0) {
        const elapsed = (Date.now() - startedAt) / 1000
        const allowed = opts.speedCapBps * elapsed + existing
        if (done > allowed) {
          const waitMs = Math.min(1000, ((done - allowed) / opts.speedCapBps) * 1000)
          await new Promise((r) => setTimeout(r, waitMs))
        }
      }
    }
    await new Promise<void>((resolve, reject) => {
      out.end(() => resolve())
      out.once('error', reject)
    })
  } catch (err) {
    out.destroy()
    const aborted = opts.signal.aborted || (err as Error).message === 'aborted'
    return { ok: false, doneBytes: done, error: aborted ? 'aborted' : 'network' }
  }
  opts.onProgress(done, 0)
  if (done !== expectedSize) return { ok: false, doneBytes: done, error: 'size-mismatch' }
  return { ok: true, doneBytes: done }
}
