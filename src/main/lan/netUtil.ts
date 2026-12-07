/**
 * v1.9 (LAN hostel cache) — network helpers: private-IP checks,
 * interface enumeration, HTTP range parsing, and path safety.
 * Pure functions (interface listing aside) for unit tests.
 */
import { networkInterfaces } from 'node:os'
import { resolve, sep } from 'node:path'

/** Strip an IPv4-mapped IPv6 prefix ("::ffff:192.168.1.5" → "192.168.1.5"). */
export function normalizeIp(ip: string): string {
  const lower = ip.toLowerCase()
  if (lower.startsWith('::ffff:')) return lower.slice('::ffff:'.length)
  return lower
}

function ipv4Parts(ip: string): number[] | null {
  const parts = ip.split('.')
  if (parts.length !== 4) return null
  const nums = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : NaN))
  if (nums.some((n) => !Number.isFinite(n) || n < 0 || n > 255)) return null
  return nums
}

/**
 * Is this address on a private/loopback/link-local network? The LAN
 * server refuses every request whose source is not private — even
 * with a valid signature — so a misbound port can never serve the
 * open internet.
 */
export function isPrivateIp(rawIp: string): boolean {
  const ip = normalizeIp(rawIp)
  const v4 = ipv4Parts(ip)
  if (v4) {
    const [a, b] = v4
    if (a === 10) return true
    if (a === 127) return true
    if (a === 172 && b >= 16 && b <= 31) return true
    if (a === 192 && b === 168) return true
    if (a === 169 && b === 254) return true
    if (a === 100 && b >= 64 && b <= 127) return true // CGNAT (Tailscale etc.)
    return false
  }
  // IPv6: loopback, link-local fe80::/10, unique-local fc00::/7.
  if (ip === '::1') return true
  if (/^fe[89ab]/.test(ip)) return true
  if (/^f[cd]/.test(ip)) return true
  return false
}

/**
 * Private IPv4 addresses to bind the LAN server on: every private
 * interface address plus loopback (the two-instance probe and
 * same-machine pairing ride loopback). Never a public address.
 */
export function privateBindAddresses(): string[] {
  const out = new Set<string>(['127.0.0.1'])
  for (const list of Object.values(networkInterfaces())) {
    for (const iface of list ?? []) {
      if (iface.family !== 'IPv4') continue
      if (isPrivateIp(iface.address)) out.add(iface.address)
    }
  }
  return [...out]
}

/** The address peers should use to reach us (first non-loopback private IPv4). */
export function primaryLanAddress(): string | null {
  for (const list of Object.values(networkInterfaces())) {
    for (const iface of list ?? []) {
      if (iface.family !== 'IPv4' || iface.internal) continue
      if (isPrivateIp(iface.address)) return iface.address
    }
  }
  return null
}

export interface ByteRange {
  start: number
  /** Inclusive end byte. */
  end: number
}

/**
 * Parse a single HTTP Range header against a file size.
 * Returns null for "no range" (serve whole file) and 'invalid'
 * for an unsatisfiable/malformed range (416).
 */
export function parseRange(header: string | undefined, size: number): ByteRange | null | 'invalid' {
  if (!header) return null
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!m) return 'invalid'
  const [, rawStart, rawEnd] = m
  if (rawStart === '' && rawEnd === '') return 'invalid'
  if (size <= 0) return 'invalid'
  if (rawStart === '') {
    // Suffix range: last N bytes.
    const n = Number(rawEnd)
    if (!Number.isFinite(n) || n <= 0) return 'invalid'
    return { start: Math.max(0, size - n), end: size - 1 }
  }
  const start = Number(rawStart)
  if (!Number.isFinite(start) || start < 0 || start >= size) return 'invalid'
  const end = rawEnd === '' ? size - 1 : Math.min(size - 1, Number(rawEnd))
  if (!Number.isFinite(end) || end < start) return 'invalid'
  return { start, end }
}

/** Content ids are SHA-256 hex — anything else is not a file we serve. */
export function isValidContentId(id: string): boolean {
  return /^[0-9a-f]{64}$/.test(id)
}

export function isValidInfoHash(h: string): boolean {
  return /^[0-9a-f]{40}$/.test(h)
}

/**
 * Join a torrent-relative path under a base dir, refusing traversal.
 * Torrent paths are peer/metadata-controlled input: `..`, absolute
 * paths, and drive tricks must never escape the download folder.
 */
export function safeJoin(baseDir: string, relPath: string): string | null {
  // Absolute paths are never valid torrent-relative paths.
  if (/^[\\/]/.test(relPath) || /^[a-zA-Z]:/.test(relPath)) return null
  const parts = relPath.split(/[\\/]+/).filter((p) => p.length > 0 && p !== '.')
  if (parts.length === 0) return null
  if (parts.some((p) => p === '..' || /^[a-zA-Z]:$/.test(p))) return null
  const base = resolve(baseDir)
  const target = resolve(base, ...parts)
  if (target !== base && !target.startsWith(base + sep)) return null
  return target
}

/** Parse "host:port" (manual peer entry). Null when malformed. */
export function parseHostPort(s: string): { host: string; port: number } | null {
  const m = /^([a-zA-Z0-9.-]{1,253}):(\d{1,5})$/.exec(s.trim())
  if (!m) return null
  const port = Number(m[2])
  if (port < 1 || port > 65535) return null
  return { host: m[1].toLowerCase(), port }
}

/** Extract a hex infohash from a magnet link (btih, hex or base32). */
export function magnetInfoHash(url: string): string | null {
  try {
    const xt = new URL(url).searchParams.get('xt') ?? ''
    const m = /^urn:btih:([a-zA-Z0-9]+)$/.exec(xt)
    if (!m) return null
    const v = m[1]
    if (/^[0-9a-fA-F]{40}$/.test(v)) return v.toLowerCase()
    if (/^[A-Z2-7]{32}$/.test(v)) return base32ToHex(v)
    return null
  } catch {
    return null
  }
}

function base32ToHex(s: string): string | null {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  let bits = 0
  let value = 0
  const bytes: number[] = []
  for (const ch of s) {
    const idx = alphabet.indexOf(ch)
    if (idx < 0) return null
    value = (value << 5) | idx
    bits += 5
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff)
      bits -= 8
    }
  }
  if (bytes.length !== 20) return null
  return bytes.map((b) => b.toString(16).padStart(2, '0')).join('')
}
