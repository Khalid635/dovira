/**
 * v2.0 (Study pack) — subtitle parsing/serialization (pure).
 *
 * SRT and WebVTT both parse into timed cues; cues serialize back
 * to SRT with timestamps preserved exactly (translation replaces
 * only the text). Cues also merge into reading segments for notes
 * and Anki cards. Parsing is forgiving: a malformed block is
 * skipped, never fatal — a partial transcript beats none.
 */
import type { TranscriptCue } from '../types.ts'

/** "00:01:23,456" / "01:23.456" / "00:01:23" -> seconds. */
export function parseTimestamp(raw: string): number | null {
  const m = /^\s*(?:(\d+):)?(\d{1,2}):(\d{2})(?:[.,](\d{1,3}))?\s*$/.exec(raw)
  if (!m) return null
  const h = m[1] ? Number(m[1]) : 0
  const min = Number(m[2])
  const sec = Number(m[3])
  const ms = m[4] ? Number(m[4].padEnd(3, '0')) : 0
  return h * 3600 + min * 60 + sec + ms / 1000
}

/** Seconds -> "00:01:23,456" (SRT) or "00:01:23.456" (VTT). */
export function formatTimestamp(seconds: number, format: 'srt' | 'vtt' = 'srt'): string {
  const total = Math.max(0, seconds)
  const h = Math.floor(total / 3600)
  const min = Math.floor((total % 3600) / 60)
  const sec = Math.floor(total % 60)
  const ms = Math.round((total - Math.floor(total)) * 1000)
  const sep = format === 'srt' ? ',' : '.'
  const p = (n: number, w = 2): string => String(n).padStart(w, '0')
  return `${p(h)}:${p(min)}:${p(sec)}${sep}${p(ms, 3)}`
}

/** Seconds -> "1:23" / "12:05" / "1:02:03" for notes and cards. */
export function formatClock(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds))
  const h = Math.floor(total / 3600)
  const min = Math.floor((total % 3600) / 60)
  const sec = total % 60
  const p = (n: number): string => String(n).padStart(2, '0')
  return h > 0 ? `${h}:${p(min)}:${p(sec)}` : `${min}:${p(sec)}`
}

const TIMING_RE =
  /(\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d{1,3})?)\s*-->\s*(\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d{1,3})?)/

/** Strip markup tags/entities from a cue line, collapse whitespace. */
export function cleanCueText(raw: string): string {
  return raw
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Parse SRT or VTT text into cues. Handles both in one pass (the
 * timing line is the anchor; index lines, WEBVTT headers, NOTE
 * blocks and cue settings are ignored).
 */
export function parseSubtitles(text: string): TranscriptCue[] {
  const cues: TranscriptCue[] = []
  const blocks = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split(/\n{2,}/)
  for (const block of blocks) {
    const lines = block.split('\n')
    const timingIdx = lines.findIndex((l) => TIMING_RE.test(l))
    if (timingIdx < 0) continue
    const m = TIMING_RE.exec(lines[timingIdx])
    if (!m) continue
    const start = parseTimestamp(m[1])
    const end = parseTimestamp(m[2])
    if (start === null || end === null || end < start) continue
    const body = cleanCueText(lines.slice(timingIdx + 1).join(' '))
    if (!body) continue
    cues.push({ start, end: end === start ? start + 0.5 : end, text: body })
  }
  return cues.sort((a, b) => a.start - b.start)
}

/** Serialize cues to SRT (timestamps preserved, 1-based indexes). */
export function cuesToSrt(cues: TranscriptCue[]): string {
  return (
    cues
      .map(
        (c, i) =>
          `${i + 1}\n${formatTimestamp(c.start)} --> ${formatTimestamp(c.end)}\n${c.text}\n`
      )
      .join('\n') + '\n'
  )
}

/** Serialize cues to WebVTT. */
export function cuesToVtt(cues: TranscriptCue[]): string {
  return (
    'WEBVTT\n\n' +
    cues
      .map((c) => `${formatTimestamp(c.start, 'vtt')} --> ${formatTimestamp(c.end, 'vtt')}\n${c.text}\n`)
      .join('\n') +
    '\n'
  )
}

/**
 * Replace cue texts with translations (same order). A missing or
 * empty translation keeps the original cue text — a subtitle file
 * with a few untranslated lines is honest; a shifted one is not.
 */
export function applyTranslations(cues: TranscriptCue[], translated: (string | null)[]): TranscriptCue[] {
  return cues.map((c, i) => {
    const t = translated[i]
    return t && t.trim() ? { ...c, text: t.trim() } : c
  })
}

export interface TranscriptSegment {
  start: number
  end: number
  text: string
  /** First cue index of the segment. */
  cueIndex: number
}

/**
 * Merge cues into reading segments of roughly `targetSec` seconds
 * (sentence boundaries preferred: a segment closes at the first
 * cue ending with . ! ? । once past the target). Segments feed
 * notes headings and Anki cards.
 */
export function segmentCues(cues: TranscriptCue[], targetSec = 45): TranscriptSegment[] {
  const segments: TranscriptSegment[] = []
  let cur: TranscriptSegment | null = null
  cues.forEach((cue, i) => {
    if (!cur) {
      cur = { start: cue.start, end: cue.end, text: cue.text, cueIndex: i }
      return
    }
    cur.end = cue.end
    cur.text = `${cur.text} ${cue.text}`.replace(/\s+/g, ' ').trim()
    const longEnough = cur.end - cur.start >= targetSec
    const sentenceEnd = /[.!?।]["')\]]?\s*$/.test(cue.text)
    if (longEnough && sentenceEnd) {
      segments.push(cur)
      cur = null
    }
  })
  if (cur) segments.push(cur)
  return segments
}

/** Full transcript as plain text (one cue per line). */
export function cuesToText(cues: TranscriptCue[]): string {
  return cues.map((c) => c.text).join('\n')
}
