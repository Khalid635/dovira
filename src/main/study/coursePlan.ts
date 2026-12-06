/**
 * v2.0 (Study pack) — course planning (pure).
 *
 * Turns a flat playlist into a course: entries are grouped into
 * week/module folders parsed from their titles ("Week 03",
 * "Module 5", "Chapter 2", "Lecture 12", Bangla digits included),
 * and every file gets an index-prefixed name so lectures sort in
 * course order on disk. Entries without a marker inherit the
 * previous entry's module (course playlists run in order); when
 * nothing carries a marker, files land at the course root with
 * numbered names — the fallback is still an ordered course.
 */
import type { CoursePlan, CoursePlanEntry, PlaylistInfo } from '../types.ts'
import { sanitizeFilename } from '../util/filename.ts'

/** Normalize Bengali digits (০-৯) to ASCII so patterns match both. */
export function normalizeDigits(text: string): string {
  return text.replace(/[০-৯]/g, (d) => String('০১২৩৪৫৬৭৮৯'.indexOf(d)))
}

interface ModuleHit {
  /** Canonical label, e.g. "Week 03" / "Module 5" / "Chapter 2". */
  label: string
  /** Folder name (label + any subtitle the title carries). */
  folder: string
}

const MODULE_WORDS: { word: string; label: string }[] = [
  { word: 'week', label: 'Week' },
  { word: 'module', label: 'Module' },
  { word: 'chapter', label: 'Chapter' },
  { word: 'unit', label: 'Unit' },
  { word: 'part', label: 'Part' },
  { word: 'section', label: 'Section' },
  { word: 'সপ্তাহ', label: 'Week' },
  { word: 'অধ্যায়', label: 'Chapter' },
  { word: 'পর্ব', label: 'Part' }
]

/**
 * Parse a module/week marker from one title. Accepts "Week 3",
 * "Week-03", "[Module 5]", "Chapter 2: Integrals", "W3" style
 * abbreviations (W/M/Ch + number at a word boundary), and Bangla
 * digits/words. Returns null when the title carries no marker.
 */
export function parseModuleMarker(title: string): ModuleHit | null {
  const t = normalizeDigits(title)
  for (const { word, label } of MODULE_WORDS) {
    // Unicode-aware boundaries: JS \b is ASCII-only and never
    // matches beside Bangla words like সপ্তাহ.
    const re = new RegExp(
      `(?<![\\p{L}\\p{N}])${word}[\\s\\-_:]*0*(\\d{1,3})(?![\\p{L}\\p{N}])`,
      'iu'
    )
    const m = re.exec(t)
    if (m) {
      const n = Number(m[1])
      const padded = label === 'Week' ? String(n).padStart(2, '0') : String(n)
      const canonical = `${label} ${padded}`
      // Keep a subtitle when the title has one after the marker
      // ("Chapter 2: Integrals" -> "Chapter 2 - Integrals"), but
      // only the part before the next separator — titles are long.
      const rest = t.slice((m.index ?? 0) + m[0].length)
      const sub = /^[\s:–—-]+([^\-|,]{2,40})/.exec(rest)
      const subtitle = sub ? sanitizeFilename(sub[1].trim()) : ''
      return {
        label: canonical,
        folder: subtitle ? `${canonical} - ${subtitle}` : canonical
      }
    }
  }
  // Abbreviations: "W3 - ...", "M05 ...", "Ch 2 ..." at the start or
  // after a separator, to avoid matching random letters mid-word.
  const abbr = /(?:^|[\s[\]()-])(W|M|Ch)[\s.-]*0*(\d{1,3})\b/i.exec(t)
  if (abbr) {
    const kind = abbr[1].toLowerCase()
    const label = kind === 'w' ? 'Week' : kind === 'm' ? 'Module' : 'Chapter'
    const n = Number(abbr[2])
    const canonical = `${label} ${label === 'Week' ? String(n).padStart(2, '0') : String(n)}`
    return { label: canonical, folder: canonical }
  }
  return null
}

/** Lecture/episode number inside a title ("Lecture 12", "Ep 4", "#7"). */
export function parseLectureNumber(title: string): number | null {
  const t = normalizeDigits(title)
  const m = /\b(?:lecture|lesson|episode|ep|class|video|part)[\s#\-_:]*0*(\d{1,4})\b/i.exec(t)
  if (m) return Number(m[1])
  const hash = /#\s*0*(\d{1,4})\b/.exec(t)
  return hash ? Number(hash[1]) : null
}

/** Strip the module marker + separators from a title for the file name. */
export function cleanLectureTitle(title: string): string {
  let t = normalizeDigits(title)
  for (const { word } of MODULE_WORDS) {
    t = t.replace(
      new RegExp(`(?<![\\p{L}\\p{N}])${word}[\\s\\-_:]*0*\\d{1,3}(?![\\p{L}\\p{N}])`, 'iu'),
      ' '
    )
  }
  t = t.replace(/\b(?:lecture|lesson|episode|ep|class)[\s#\-_:]*0*\d{1,4}\b/i, ' ')
  t = t.replace(/^\s*[\d\s.\-–—:|]+/, ' ')
  t = t.replace(/\s{2,}/g, ' ').replace(/^[\s\-–—:|]+|[\s\-–—:|]+$/g, '')
  return t.trim() || title.trim()
}

/**
 * Build the course plan for a playlist. Pure: same playlist in,
 * same plan out — the preview the user confirms is exactly what
 * gets downloaded.
 */
export function planCourse(playlist: PlaylistInfo): CoursePlan {
  const folder = sanitizeFilename(playlist.title) || 'Course'
  const entries: CoursePlanEntry[] = []
  const moduleOrder: { label: string; folder: string; count: number }[] = []
  const moduleByLabel = new Map<string, { label: string; folder: string; count: number }>()
  let current: ModuleHit | null = null
  let anyMarker = false

  playlist.entries.forEach((e, i) => {
    const index = i + 1
    const hit = parseModuleMarker(e.title)
    if (hit) {
      current = hit
      anyMarker = true
    }
    const moduleLabel = current?.label ?? null
    const moduleFolder = current?.folder ?? ''
    const groupKey = moduleLabel ?? ''
    let group = moduleByLabel.get(groupKey)
    if (!group) {
      group = { label: groupKey, folder: moduleFolder, count: 0 }
      moduleByLabel.set(groupKey, group)
      moduleOrder.push(group)
    }
    group.count++
    const clean = sanitizeFilename(cleanLectureTitle(e.title)) || `Lecture ${index}`
    const prefix = String(index).padStart(2, '0')
    entries.push({
      index,
      videoId: e.id,
      title: e.title,
      url: e.url,
      duration: e.duration,
      thumbnail: e.thumbnail,
      moduleLabel,
      folder: moduleFolder,
      filename: `${prefix} - ${clean}.mp4`
    })
  })

  // No markers anywhere: the root group is the whole course —
  // present it as one numbered list, not a fake module.
  const modules = anyMarker
    ? moduleOrder
    : [{ label: '', folder: '', count: entries.length }]

  return {
    url: playlist.url,
    title: playlist.title,
    uploader: playlist.uploader,
    folder,
    entries,
    modules
  }
}

/** Entries of a plan grouped by module label ('' = root group). */
export function groupPlanByModule(
  plan: CoursePlan
): { label: string; folder: string; entries: CoursePlanEntry[] }[] {
  const out: { label: string; folder: string; entries: CoursePlanEntry[] }[] = []
  const byLabel = new Map<string, { label: string; folder: string; entries: CoursePlanEntry[] }>()
  for (const e of plan.entries) {
    const key = e.moduleLabel ?? ''
    let g = byLabel.get(key)
    if (!g) {
      g = { label: key, folder: e.folder, entries: [] }
      byLabel.set(key, g)
      out.push(g)
    }
    g.entries.push(e)
  }
  return out
}
