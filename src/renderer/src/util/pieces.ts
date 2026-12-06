/**
 * v1.5: aria2 piece-bitfield -> chunk-map segments. Pure functions (no
 * imports) so they can be unit-tested with plain Node.
 *
 * aria2 reports the bitfield as a hex string where the highest bit of the
 * first nibble is piece 0 (MSB-first). The card's ~3px chunk-map line
 * renders one flex segment per bucket; a bucket aggregates the pieces it
 * covers and is 'full' when every piece landed, 'partial' when some did,
 * 'empty' when none did.
 */

export type SegmentState = 'full' | 'partial' | 'empty'

/** Is piece `index` set in the hex bitfield? (MSB-first per aria2.) */
export function pieceDone(bitfield: string, index: number): boolean {
  const nibble = parseInt(bitfield[Math.floor(index / 4)] ?? '0', 16)
  if (Number.isNaN(nibble)) return false
  return (nibble & (8 >> (index % 4))) !== 0
}

/** How many of the first `numPieces` pieces are downloaded. */
export function countDownloadedPieces(bitfield: string | null, numPieces: number): number {
  if (!bitfield || numPieces <= 0) return 0
  let n = 0
  for (let i = 0; i < numPieces; i++) if (pieceDone(bitfield, i)) n++
  return n
}

/**
 * Bucket the piece map into at most `maxSegments` visual segments.
 * Returns [] when there is no piece data (caller falls back to percent).
 */
export function bitfieldSegments(
  bitfield: string | null,
  numPieces: number,
  maxSegments = 72
): SegmentState[] {
  if (!bitfield || numPieces <= 0 || maxSegments <= 0) return []
  const buckets = Math.min(numPieces, maxSegments)
  const out: SegmentState[] = []
  for (let b = 0; b < buckets; b++) {
    const start = Math.floor((b * numPieces) / buckets)
    const end = Math.max(start + 1, Math.floor(((b + 1) * numPieces) / buckets))
    let done = 0
    for (let i = start; i < end; i++) if (pieceDone(bitfield, i)) done++
    out.push(done === 0 ? 'empty' : done === end - start ? 'full' : 'partial')
  }
  return out
}

/**
 * Percent-based segments for engines without a piece map (yt-dlp rows):
 * the same chunked look, filled left-to-right by percent. Honest fallback -
 * the drawer says pieces are an aria2-only detail.
 */
export function percentSegments(pct: number | null, maxSegments = 72): SegmentState[] {
  if (pct === null || !Number.isFinite(pct)) return []
  const clamped = Math.min(100, Math.max(0, pct))
  const full = Math.floor((clamped / 100) * maxSegments)
  const out: SegmentState[] = []
  for (let i = 0; i < maxSegments; i++) out.push(i < full ? 'full' : 'empty')
  return out
}

/** Percent complete from byte counts; null when the total is unknown. */
export function percentOf(doneBytes: number, totalBytes: number): number | null {
  if (!Number.isFinite(totalBytes) || totalBytes <= 0) return null
  return Math.min(100, Math.max(0, (doneBytes / totalBytes) * 100))
}
