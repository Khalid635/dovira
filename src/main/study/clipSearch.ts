/**
 * v2.0 (Study pack) — transcript clip search (pure).
 *
 * Finds where a phrase is spoken in a transcript so the user can
 * download just that moment. Matching is case-insensitive and
 * spans cue boundaries (a phrase split across two subtitle lines
 * still matches). The clip range pads the match on both sides and
 * clamps to the video length.
 */
import type { TranscriptCue, TranscriptMatch } from '../types.ts'

function normalize(s: string): string {
  return s.toLowerCase().replace(/\s+/g, ' ').trim()
}

/**
 * Search cues for `query`. Returns matches in time order, each
 * with the matched text and a little surrounding context. The
 * search runs over the joined cue text with an offset map back
 * to cue indexes, so cross-cue phrases match exactly once.
 */
export function searchTranscript(
  cues: TranscriptCue[],
  query: string,
  maxMatches = 20
): TranscriptMatch[] {
  const q = normalize(query)
  if (!q || cues.length === 0) return []
  // Join cues with single spaces; remember where each cue starts.
  const starts: number[] = []
  let joined = ''
  cues.forEach((c, i) => {
    starts.push(joined.length)
    joined += (i === 0 ? '' : ' ') + normalize(c.text)
  })
  const cueAt = (offset: number): number => {
    let idx = 0
    for (let i = 0; i < starts.length; i++) {
      if (starts[i] <= offset) idx = i
      else break
    }
    return idx
  }
  const matches: TranscriptMatch[] = []
  let from = 0
  while (matches.length < maxMatches) {
    const at = joined.indexOf(q, from)
    if (at < 0) break
    const first = cueAt(at)
    const last = cueAt(at + q.length - 1)
    const text = cues
      .slice(first, last + 1)
      .map((c) => c.text)
      .join(' ')
    matches.push({
      cueIndex: first,
      start: cues[first].start,
      end: cues[last].end,
      text,
      contextBefore: first > 0 ? cues[first - 1].text : '',
      contextAfter: last + 1 < cues.length ? cues[last + 1].text : ''
    })
    from = at + q.length
  }
  return matches
}

/**
 * The download range for a match: padded on both sides, clamped
 * to [0, duration]. Returns whole seconds (yt-dlp sections accept
 * fractional, but whole seconds keep names and logs readable).
 */
export function clipRange(
  match: { start: number; end: number },
  paddingSec: number,
  durationSec: number | null
): { start: number; end: number } {
  const pad = Math.max(0, paddingSec)
  let start = Math.floor(Math.max(0, match.start - pad))
  let end = Math.ceil(match.end + pad)
  if (durationSec !== null && durationSec > 0) {
    end = Math.min(end, Math.ceil(durationSec))
    start = Math.min(start, Math.max(0, end - 1))
  }
  if (end <= start) end = start + 1
  return { start, end }
}

/** Seconds -> the "*start-end" section value yt-dlp expects. */
export function sectionArg(range: { start: number; end: number }): string {
  return `*${range.start}-${range.end}`
}
