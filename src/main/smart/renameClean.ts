/**
 * v1.8 (Signature core) — content-aware clean rename.
 *
 * Release-style filenames ("Movie.Name.2024.1080p.WEB-DL.x264-
 * [www.example.com].mkv") become readable ("Movie Name (2024)
 * [1080p].mkv"): site tags stripped, dot/underscore separators
 * normalized, episode markers canonicalized (1x02 -> S01E02), the
 * year parenthesized, one quality tag kept. Pure function — the
 * queue applies it with a preview + undo (original_filename).
 *
 * Deliberately conservative: a name it cannot improve comes back
 * unchanged (changed=false) so the UI never nags.
 */
import { sanitizeFilename } from '../util/filename.ts'

export interface CleanNameResult {
  name: string
  changed: boolean
}

const QUALITY_TAGS = [
  '2160p',
  '1440p',
  '1080p',
  '720p',
  '480p',
  '360p',
  '4k',
  'uhd',
  'hdr',
  'web-dl',
  'webrip',
  'bluray',
  'brrip',
  'hdrip',
  'dvdrip',
  'hdtv',
  'x264',
  'x265',
  'h264',
  'h265',
  'hevc',
  'avc',
  'aac',
  'ac3',
  'dts',
  'remux',
  'proper',
  'repack',
  'extended',
  'unrated'
]

/** Release-group / site junk that never belongs in a clean name. */
const JUNK_PATTERNS: RegExp[] = [
  /\[[^\]]*(?:www\.|https?:|\.com|\.net|\.org|\.io|\.xyz|\.site)[^\]]*\]/gi,
  /\([^)]*(?:www\.|https?:|\.com|\.net|\.org|\.io)[^)]*\)/gi,
  /\bwww\.[a-z0-9-]+\.[a-z]{2,}\b/gi,
  /\b(?:yts|yify|galaxyrg|rarbg|ettv|eztv|fgt|psa|tigole|qxr|mkvcage|pahe|sdmoviespoint|katmoviehd|filmyzilla|downloadhub|moviescounter)\b/gi,
  /\[(?:eztv|rarbg|yts[^\]]*)\]/gi
]

export function cleanReleaseName(filename: string): CleanNameResult {
  const dot = filename.lastIndexOf('.')
  const ext = dot > 0 ? filename.slice(dot + 1).toLowerCase() : ''
  let base = dot > 0 ? filename.slice(0, dot) : filename
  const original = filename

  for (const re of JUNK_PATTERNS) base = base.replace(re, ' ')

  // Episode markers first (before separators are flattened):
  // "s01e02", "S1E2", "1x02", "season 1 episode 2".
  let episode: string | null = null
  const epMatch =
    base.match(/\bs(\d{1,2})e(\d{1,3})\b/i) ??
    base.match(/\b(\d{1,2})x(\d{1,3})\b/) ??
    base.match(/\bseason\s*(\d{1,2})\s*(?:episode|ep)\s*(\d{1,3})\b/i)
  if (epMatch) {
    const s = String(Number(epMatch[1])).padStart(2, '0')
    const e = String(Number(epMatch[2])).padStart(2, '0')
    episode = `S${s}E${e}`
    base = base.replace(epMatch[0], ' ')
  }

  // Year (1900-2099), kept once and parenthesized at the end.
  let year: string | null = null
  const yearMatch = base.match(/\b(19\d{2}|20\d{2})\b/)
  if (yearMatch) {
    year = yearMatch[1]
    base = base.replace(yearMatch[0], ' ')
  }

  // Quality: keep the best resolution tag, drop codec/source noise.
  let quality: string | null = null
  const lower = base.toLowerCase()
  for (const tag of ['2160p', '1440p', '1080p', '720p', '480p', '360p']) {
    if (new RegExp(`\\b${tag}\\b`).test(lower)) {
      quality = tag
      break
    }
  }
  if (!quality && /\b(4k|uhd)\b/.test(lower)) quality = '2160p'

  // Flatten separators: dots/underscores between words become spaces.
  base = base.replace(/[._]+/g, ' ')
  // Drop quality/codec/source tokens and bracket leftovers.
  const tokens = base
    .replace(/[[\](){}]/g, ' ')
    .split(/\s+/)
    .filter((tok) => {
      const t = tok.toLowerCase().replace(/^-+|-+$/g, '')
      if (!t) return false
      if (QUALITY_TAGS.includes(t)) return false
      if (/^(web|dl|rip|hd|sd|cam|ts|tc|scr|dvd|bd|amzn|nf|dsnp|hmax|atvp)$/.test(t)) return false
      if (/^\d{3,4}p$/.test(t)) return false
      return true
    })
  let title = tokens.join(' ').replace(/\s+/g, ' ').trim()
  title = title.replace(/^[-–—\s]+|[-–—\s]+$/g, '').trim()
  if (!title) return { name: original, changed: false }

  let out = title
  if (episode) out = `${out} ${episode}`
  if (year) out = `${out} (${year})`
  if (quality) out = `${out} [${quality}]`
  if (ext) out = `${out}.${ext}`
  out = sanitizeFilename(out)
  return { name: out, changed: out !== original }
}
