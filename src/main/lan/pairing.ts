/**
 * v1.9 (LAN hostel cache) — pairing crypto + request signing.
 *
 * Pairing: X25519 ECDH. Both sides derive the same shared secret
 * and show a 6-digit SAS (short authentication string) derived from
 * it; the users confirm the codes match before either side stores
 * the peer. A man-in-the-middle on the LAN would derive different
 * secrets on each side, so the codes would not match.
 *
 * After pairing, every index/file request is HMAC-SHA256 signed
 * over `ts.method.path.sha256(body)` with a 300s freshness window.
 * Pure functions over node:crypto — unit-tested without Electron.
 */
import {
  createHash,
  createHmac,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
  type KeyObject
} from 'node:crypto'

export interface PairKeyPair {
  /** Base64url raw 32-byte X25519 public key (JWK `x`). */
  publicKeyB64: string
  privateKey: KeyObject
}

export function generatePairKeyPair(): PairKeyPair {
  const { publicKey, privateKey } = generateKeyPairSync('x25519')
  const jwk = publicKey.export({ format: 'jwk' }) as { x?: string }
  if (!jwk.x) throw new Error('x25519 public key export failed')
  return { publicKeyB64: jwk.x, privateKey }
}

function publicKeyFromB64(b64: string): KeyObject {
  return createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x: b64 }, format: 'jwk' })
}

/**
 * Derive the pairing shared secret (32 bytes) from our private key
 * and the peer's public key. HKDF domain-separates it from the raw
 * ECDH output. Returns null on any malformed input.
 */
export function deriveSharedSecret(privateKey: KeyObject, peerPublicB64: string): Buffer | null {
  try {
    if (!/^[A-Za-z0-9_-]{40,50}$/.test(peerPublicB64)) return null
    const raw = diffieHellman({ privateKey, publicKey: publicKeyFromB64(peerPublicB64) })
    if (raw.length !== 32) return null
    return Buffer.from(hkdfSync('sha256', raw, 'dovira-lan-v1', 'pairing', 32))
  } catch {
    return null
  }
}

/** 6-digit short authentication string both users compare aloud. */
export function sasCode(secret: Buffer): string {
  const mac = createHmac('sha256', secret).update('dovira-sas').digest()
  const n = mac.readUInt32BE(0) % 1_000_000
  return String(n).padStart(6, '0')
}

export function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex')
}

/** Sign one LAN request. `body` is the raw request body ('' for GET). */
export function signRequest(
  secret: Buffer,
  method: string,
  path: string,
  body: string,
  ts: number
): string {
  const payload = `${ts}.${method.toUpperCase()}.${path}.${sha256Hex(body)}`
  return createHmac('sha256', secret).update(payload).digest('hex')
}

export const SIGN_WINDOW_MS = 300_000

/** Verify a signed LAN request (freshness + constant-time compare). */
export function verifyRequest(
  secret: Buffer,
  method: string,
  path: string,
  body: string,
  ts: number,
  signature: string,
  now: number
): boolean {
  if (!Number.isFinite(ts) || Math.abs(now - ts) > SIGN_WINDOW_MS) return false
  if (!/^[0-9a-f]{64}$/.test(signature)) return false
  const expected = signRequest(secret, method, path, body, ts)
  const a = Buffer.from(expected)
  const b = Buffer.from(signature)
  return a.length === b.length && timingSafeEqual(a, b)
}

/** A fresh QR-share token (64 hex chars). Only its hash is stored. */
export function newShareToken(): string {
  return randomBytes(32).toString('hex')
}

export function shareTokenHash(token: string): string {
  return sha256Hex(token)
}

export function isValidShareToken(token: string): boolean {
  return /^[0-9a-f]{64}$/.test(token)
}

/** Constant-time string equality for token-hash lookups. */
export function constantTimeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a)
  const bb = Buffer.from(b)
  if (ab.length !== bb.length) {
    timingSafeEqual(ab, ab)
    return false
  }
  return timingSafeEqual(ab, bb)
}
