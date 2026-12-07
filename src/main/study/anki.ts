/**
 * v2.0 (Study pack) — Anki deck export (pure).
 *
 * Builds an Anki-importable TSV: one card per transcript segment
 * (or chapter). Front = a recall prompt built from the segment's
 * own heading/first sentence; back = the segment's transcript
 * text plus a timestamp link back to the video. Extractive only
 * — cards quote the lecture, they never invent facts.
 *
 * Format: Anki text import, tab-separated, with the standard
 * header directives (#separator:tab, #html:true, #columns).
 * Newlines inside fields become <br>; tabs are stripped.
 */
import type { TranscriptCue, VideoChapter } from '../types.ts'
import { notesSections, timestampLink } from './notes.ts'
import { formatClock } from './subtitles.ts'

export interface AnkiCard {
  front: string
  back: string
  tags: string
}

export interface AnkiInput {
  title: string
  url: string
  courseTitle?: string | null
  moduleLabel?: string | null
  chapters: VideoChapter[]
  cues: TranscriptCue[]
  language: 'en' | 'bn'
}

/** Anki tags cannot contain spaces — collapse to underscores. */
export function ankiTag(raw: string): string {
  return raw
    .replace(/\s+/g, '_')
    .replace(/[^\p{L}\p{N}_-]/gu, '')
    .slice(0, 60)
}

function escapeField(text: string): string {
  return text
    .replace(/\t/g, ' ')
    .replace(/\r?\n/g, '<br>')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

/** Cards for one video (empty when there is no transcript). */
export function buildAnkiCards(input: AnkiInput): AnkiCard[] {
  const sections = notesSections(input.chapters, input.cues)
  const tags = [
    'dovira-study',
    input.courseTitle ? ankiTag(input.courseTitle) : '',
    input.moduleLabel ? ankiTag(input.moduleLabel) : ''
  ]
    .filter(Boolean)
    .join(' ')
  const cards: AnkiCard[] = []
  for (const s of sections) {
    if (!s.text) continue
    const prompt =
      input.language === 'bn'
        ? `মনে করো: “${s.heading}” — এই অংশে কী বলা হয়েছে?`
        : `Recall: “${s.heading}” — what was covered in this part?`
    const link = timestampLink(input.url, s.start)
    const back = `${escapeHtml(s.text)}<br><br><a href="${link}">▶ ${formatClock(s.start)} — ${escapeHtml(input.title)}</a>`
    cards.push({ front: escapeField(prompt), back: escapeField(back), tags })
  }
  return cards
}

/** Serialize cards to an Anki-importable TSV document. */
export function ankiTsv(cards: AnkiCard[], deckName: string): string {
  const lines = [
    '#separator:tab',
    '#html:true',
    '#columns:Front\tBack\tTags',
    `#deck:${escapeField(deckName)}`
  ]
  for (const c of cards) {
    lines.push(`${c.front}\t${c.back}\t${c.tags}`)
  }
  return lines.join('\n') + '\n'
}

/**
 * Validate an Anki TSV the way Anki's importer would read it:
 * directive lines start with #, every card line has exactly 3
 * tab-separated non-empty fields. Returns the card count.
 */
export function validateAnkiTsv(text: string): { ok: boolean; cards: number; error?: string } {
  let cards = 0
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    if (line.startsWith('#')) continue
    const fields = line.split('\t')
    if (fields.length !== 3) {
      return { ok: false, cards, error: `line has ${fields.length} fields, expected 3` }
    }
    if (!fields[0].trim() || !fields[1].trim()) {
      return { ok: false, cards, error: 'empty front or back field' }
    }
    cards++
  }
  return { ok: cards > 0, cards, error: cards > 0 ? undefined : 'no cards' }
}
