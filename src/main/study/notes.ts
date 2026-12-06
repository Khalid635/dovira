/**
 * v2.0 (Study pack) — notes skeleton generation (pure).
 *
 * One Markdown file per video: title, course/module context,
 * timestamped headings (real chapters when the video has them,
 * transcript segments otherwise), the transcript text under each
 * heading, and an empty "My notes" section for the student.
 * Everything here is extractive — headings and text come from
 * the video's own chapters/captions, nothing is invented.
 */
import type { TranscriptCue, VideoChapter } from '../types.ts'
import { formatClock, segmentCues, type TranscriptSegment } from './subtitles.ts'

export interface NotesInput {
  title: string
  url: string
  duration: number | null
  courseTitle?: string | null
  moduleLabel?: string | null
  chapters: VideoChapter[]
  cues: TranscriptCue[]
  /** 'en' | 'bn' — the app language for the skeleton's own labels. */
  language: 'en' | 'bn'
}

const LABELS = {
  en: {
    course: 'Course',
    module: 'Module',
    source: 'Source',
    duration: 'Duration',
    myNotes: 'My notes',
    myNotesHint: 'Write your own notes here.',
    transcript: 'Transcript',
    noTranscript: 'No transcript was available for this video.'
  },
  bn: {
    course: 'কোর্স',
    module: 'মডিউল',
    source: 'সোর্স',
    duration: 'সময়কাল',
    myNotes: 'আমার নোট',
    myNotesHint: 'নিজের নোট এখানে লেখো।',
    transcript: 'ট্রান্সক্রিপ্ট',
    noTranscript: 'এই ভিডিওর কোনো ট্রান্সক্রিপ্ট পাওয়া যায়নি।'
  }
} as const

/** A watch link with a timestamp (YouTube-style ?t=; harmless elsewhere). */
export function timestampLink(url: string, seconds: number): string {
  const t = Math.max(0, Math.floor(seconds))
  try {
    const u = new URL(url)
    if (/youtube\.com|youtu\.be/i.test(u.hostname)) {
      u.searchParams.set('t', `${t}s`)
      return u.toString()
    }
  } catch {
    // Fall through to the raw URL.
  }
  return url
}

interface NotesSection {
  heading: string
  start: number
  text: string
}

/** Chapters win; without them, transcript segments become sections. */
export function notesSections(
  chapters: VideoChapter[],
  cues: TranscriptCue[]
): NotesSection[] {
  if (chapters.length > 0) {
    return chapters.map((ch, i) => {
      const end = ch.end ?? chapters[i + 1]?.start ?? Number.POSITIVE_INFINITY
      const text = cues
        .filter((c) => c.start >= ch.start && c.start < end)
        .map((c) => c.text)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim()
      return { heading: ch.title, start: ch.start, text }
    })
  }
  return segmentCues(cues).map((s: TranscriptSegment) => ({
    heading: firstSentence(s.text),
    start: s.start,
    text: s.text
  }))
}

/** First sentence of a segment, trimmed to a heading-sized phrase. */
export function firstSentence(text: string, maxLen = 80): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  const m = /^[^.!?।]{4,}?[.!?।]/.exec(clean)
  const s = m ? m[0] : clean
  return s.length > maxLen ? `${s.slice(0, maxLen - 1).trim()}…` : s
}

/** Build the notes Markdown for one video. */
export function buildNotesMarkdown(input: NotesInput): string {
  const L = LABELS[input.language]
  const lines: string[] = []
  lines.push(`# ${input.title}`)
  lines.push('')
  if (input.courseTitle) lines.push(`- **${L.course}:** ${input.courseTitle}`)
  if (input.moduleLabel) lines.push(`- **${L.module}:** ${input.moduleLabel}`)
  lines.push(`- **${L.source}:** ${input.url}`)
  if (input.duration) lines.push(`- **${L.duration}:** ${formatClock(input.duration)}`)
  lines.push('')
  lines.push(`## ${L.myNotes}`)
  lines.push('')
  lines.push(`_${L.myNotesHint}_`)
  lines.push('')
  lines.push(`## ${L.transcript}`)
  lines.push('')
  const sections = notesSections(input.chapters, input.cues)
  if (sections.length === 0) {
    lines.push(`_${L.noTranscript}_`)
    lines.push('')
    return lines.join('\n')
  }
  for (const s of sections) {
    const link = timestampLink(input.url, s.start)
    lines.push(`### [${formatClock(s.start)}](${link}) — ${s.heading}`)
    lines.push('')
    if (s.text) {
      lines.push(s.text)
      lines.push('')
    }
  }
  return lines.join('\n')
}
