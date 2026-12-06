/**
 * v1.8 (Signature core) — perceptual duplicate detection (pure math).
 *
 * dHash (difference hash): a frame is reduced to a 9x8 grayscale
 * grid; each row's horizontal gradient becomes 8 bits -> 64-bit
 * hash. Two encodes of the same video at different resolutions keep
 * nearly identical gradients, so a small Hamming distance flags
 * "same content" even when the bytes (and SHA-256) differ entirely.
 *
 * Frame extraction lives in frameHash.ts (ffmpeg); everything here
 * is pure and unit-tested.
 */

export const DHASH_W = 9
export const DHASH_H = 8
/** Max Hamming distance (of 64) still considered the same content. */
export const DUPLICATE_THRESHOLD = 10

/**
 * dHash of a 9x8 grayscale grid (row-major, 72 values 0-255).
 * Returns a 16-char lowercase hex string (64 bits).
 */
export function dhashFromGray(gray: ArrayLike<number>): string {
  if (gray.length < DHASH_W * DHASH_H) throw new Error('dhash needs a 9x8 grid')
  let hex = ''
  for (let y = 0; y < DHASH_H; y++) {
    let byte = 0
    for (let x = 0; x < DHASH_W - 1; x++) {
      const left = gray[y * DHASH_W + x]
      const right = gray[y * DHASH_W + x + 1]
      byte = (byte << 1) | (left > right ? 1 : 0)
    }
    hex += byte.toString(16).padStart(2, '0')
  }
  return hex
}

/** Hamming distance between two 64-bit hex dHashes (0-64). */
export function hammingDistance(a: string, b: string): number {
  if (a.length !== b.length || a.length === 0) return Number.POSITIVE_INFINITY
  let dist = 0
  for (let i = 0; i < a.length; i++) {
    let x = parseInt(a[i], 16) ^ parseInt(b[i], 16)
    while (x) {
      dist += x & 1
      x >>= 1
    }
  }
  return dist
}

/** Same content? Distance within the duplicate threshold. */
export function isDuplicateContent(a: string, b: string, threshold = DUPLICATE_THRESHOLD): boolean {
  return hammingDistance(a, b) <= threshold
}

/**
 * Average several frame hashes into one representative: per-bit
 * majority vote. Robust to one odd frame (a fade, a logo card).
 * Needs an odd count for clean majorities; ties resolve to 0.
 */
export function majorityHash(hashes: string[]): string | null {
  if (hashes.length === 0) return null
  if (hashes.length === 1) return hashes[0]
  const len = hashes[0].length
  if (hashes.some((h) => h.length !== len)) return null
  let out = ''
  for (let i = 0; i < len; i++) {
    let nibble = 0
    for (let bit = 3; bit >= 0; bit--) {
      let ones = 0
      for (const h of hashes) {
        if ((parseInt(h[i], 16) >> bit) & 1) ones++
      }
      nibble = (nibble << 1) | (ones * 2 > hashes.length ? 1 : 0)
    }
    out += nibble.toString(16)
  }
  return out
}
