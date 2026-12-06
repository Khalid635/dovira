/**
 * v1.8 (Signature core) — AI batch rules.
 *
 * A deterministic local parser turns a natural-language rule
 * ("only 720p, under 2 GB, Bangla subtitles if available" /
 * "শুধু ৭২০পি, ২ জিবি-এর বেশি না, বাংলা সাবটাইটেল থাকলে") into a
 * structured BatchRule, and applyBatchRule judges list items against
 * it with per-item reasons. No API key, no network — the common
 * cases are pure grammar. When the parser leaves fragments unparsed
 * AND the user enabled model refinement, the queue asks a model
 * (local Ollama/LM Studio or Gemini) to fill the gaps; the model
 * output is validated field-by-field and can only ADD constraints
 * the local parser missed (see mergeModelRule).
 *
 * Unknown item facts (a playlist entry has no size/height yet) pass
 * the related constraint — a rule can only exclude what it can prove
 * violates it. The dialog shows that honestly.
 */
import type { BatchRule, RuleVerdict } from '../types.ts'

export interface RuleItem {
  id: string
  title: string
  /** Heights the item offers (empty/omitted = unknown, e.g. playlist). */
  heights?: number[]
  /** Best-known size in bytes (null = unknown). */
  sizeBytes?: number | null
  /** Container extension of the best format / file (lowercase, no dot). */
  ext?: string | null
  kind?: 'video' | 'audio' | 'file'
  subtitleLangs?: string[]
  autoCaptionLangs?: string[]
  durationSec?: number | null
}

export function emptyRule(): BatchRule {
  return {
    exactHeight: null,
    maxHeight: null,
    minHeight: null,
    maxBytes: null,
    minBytes: null,
    formats: [],
    excludeFormats: [],
    subtitleLang: null,
    requireSubtitles: false,
    maxCount: null,
    maxDurationSec: null,
    minDurationSec: null,
    audioOnly: false,
    videoOnly: false,
    includeKeywords: [],
    excludeKeywords: [],
    unparsed: []
  }
}

/** True when the rule constrains anything at all. */
export function ruleIsEmpty(r: BatchRule): boolean {
  return (
    r.exactHeight === null &&
    r.maxHeight === null &&
    r.minHeight === null &&
    r.maxBytes === null &&
    r.minBytes === null &&
    r.formats.length === 0 &&
    r.excludeFormats.length === 0 &&
    r.subtitleLang === null &&
    !r.requireSubtitles &&
    r.maxCount === null &&
    r.maxDurationSec === null &&
    r.minDurationSec === null &&
    !r.audioOnly &&
    !r.videoOnly &&
    r.includeKeywords.length === 0 &&
    r.excludeKeywords.length === 0
  )
}

const BN_DIGITS: Record<string, string> = {
  '০': '0',
  '১': '1',
  '২': '2',
  '৩': '3',
  '৪': '4',
  '৫': '5',
  '৬': '6',
  '৭': '7',
  '৮': '8',
  '৯': '9'
}

/** Bangla digits -> ASCII so one grammar serves both languages. */
export function normalizeDigits(s: string): string {
  return s.replace(/[০-৯]/g, (c) => BN_DIGITS[c] ?? c)
}

const HEIGHT_WORDS: Record<string, number> = {
  '4k': 2160,
  uhd: 2160,
  '2k': 1440,
  qhd: 1440,
  fhd: 1080,
  'full hd': 1080,
  hd: 720
}

const SIZE_UNITS: Record<string, number> = {
  kb: 1e3,
  mb: 1e6,
  gb: 1e9,
  tb: 1e12,
  কেবি: 1e3,
  এমবি: 1e6,
  জিবি: 1e9,
  টিবি: 1e12,
  kilobytes: 1e3,
  megabytes: 1e6,
  gigabytes: 1e9,
  terabytes: 1e12
}

const KNOWN_FORMATS = [
  'mp4',
  'mkv',
  'webm',
  'mov',
  'avi',
  'mp3',
  'm4a',
  'flac',
  'wav',
  'ogg',
  'opus',
  'aac',
  'zip',
  'rar',
  '7z',
  'pdf',
  'epub',
  'exe',
  'msi',
  'apk',
  'iso',
  'jpg',
  'png',
  'gif'
]

const SUB_LANGS: Record<string, string> = {
  bangla: 'bn',
  bengali: 'bn',
  বাংলা: 'bn',
  english: 'en',
  ইংরেজি: 'en',
  hindi: 'hi',
  হিন্দি: 'hi',
  spanish: 'es',
  french: 'fr',
  german: 'de',
  japanese: 'ja',
  korean: 'ko',
  arabic: 'ar',
  urdu: 'ur'
}

const MAX_WORDS = [
  'max',
  'maximum',
  'up to',
  'at most',
  'under',
  'below',
  'less than',
  'no more than',
  'not more than',
  'সর্বোচ্চ',
  'এর বেশি না',
  'এর বেশি নয়',
  'বেশি না',
  'কম',
  'এর কম',
  'এর নিচে'
]
const MIN_WORDS = [
  'at least',
  'minimum',
  'min',
  'more than',
  'over',
  'above',
  'কমপক্ষে',
  'কমপক্ষে',
  'এর বেশি',
  'এর উপরে'
]
const ONLY_WORDS = ['only', 'শুধু', 'শুধুমাত্র', 'কেবল']

function hasAny(clause: string, words: string[]): boolean {
  return words.some((w) => clause.includes(w))
}

/** Parse one clause; returns true when it produced at least one constraint. */
function parseClause(clauseRaw: string, rule: BatchRule): boolean {
  const clause = clauseRaw.trim().toLowerCase()
  if (!clause) return true
  let matched = false

  // Quoted keyword: "gradient descent" / 'lofi' — include, or exclude
  // when the clause says no/without/skip/বাদে.
  const quoted = clause.match(/"([^"]+)"|'([^']+)'/)
  if (quoted) {
    const kw = (quoted[1] ?? quoted[2] ?? '').trim()
    if (kw) {
      if (hasAny(clause, ['without', 'skip', 'no ', 'not ', 'বাদে', 'ছাড়া', 'না'])) {
        rule.excludeKeywords.push(kw)
      } else {
        rule.includeKeywords.push(kw)
      }
      matched = true
    }
  }

  // Resolution: "720p", "1080", "4k", "full hd"…
  const heightMatch = clause.match(/\b(2160|1440|1080|720|480|360|240)\s*p?\b/)
  const heightWord = Object.keys(HEIGHT_WORDS).find((w) =>
    new RegExp(`\\b${w.replace(' ', '\\s+')}\\b`).test(clause)
  )
  const height = heightMatch ? Number(heightMatch[1]) : heightWord ? HEIGHT_WORDS[heightWord] : null
  if (height) {
    if (hasAny(clause, MAX_WORDS) && !hasAny(clause, ONLY_WORDS)) {
      rule.maxHeight = height
    } else if (hasAny(clause, MIN_WORDS) || clause.includes('+')) {
      rule.minHeight = height
    } else {
      rule.exactHeight = height
    }
    matched = true
  }

  // Size: "2 gb", "500mb", "2 জিবি", "1.5 gigabytes"…
  // No trailing \b: ASCII word boundaries fail after Bangla units
  // ("জিবি-এর" — ি and - are both non-word chars), so a lookahead
  // guards against longer ASCII words instead ("2 gbps" is not 2 GB).
  const sizeMatch = clause.match(
    /(\d+(?:\.\d+)?)\s*(kb|mb|gb|tb|কেবি|এমবি|জিবি|টিবি|kilobytes|megabytes|gigabytes|terabytes)(?![a-z0-9])/
  )
  if (sizeMatch) {
    const bytes = Math.round(Number(sizeMatch[1]) * SIZE_UNITS[sizeMatch[2]])
    if (hasAny(clause, MIN_WORDS) && !hasAny(clause, MAX_WORDS)) rule.minBytes = bytes
    else rule.maxBytes = bytes
    matched = true
  }

  // Duration: "10 minutes", "1 hour", "১০ মিনিট", "2 ঘণ্টা"…
  const durMatch = clause.match(
    /(\d+(?:\.\d+)?)\s*(minutes?|mins?|hours?|hrs?|seconds?|secs?|মিনিট|ঘণ্টা|ঘন্টা|সেকেন্ড)/
  )
  if (durMatch) {
    const n = Number(durMatch[1])
    const unit = durMatch[2]
    const mult = /hour|hr|ঘণ্টা|ঘন্টা/.test(unit) ? 3600 : /sec|সেকেন্ড/.test(unit) ? 1 : 60
    const sec = Math.round(n * mult)
    if (hasAny(clause, MIN_WORDS) && !hasAny(clause, MAX_WORDS)) rule.minDurationSec = sec
    else rule.maxDurationSec = sec
    matched = true
  }

  // Formats: known extensions mentioned in the clause.
  const fmts = KNOWN_FORMATS.filter((f) => new RegExp(`\\b${f}\\b`).test(clause))
  if (fmts.length > 0) {
    const negative = hasAny(clause, ['no ', 'not ', 'without', 'বাদে', 'ছাড়া', 'না'])
    for (const f of fmts) {
      if (negative && !hasAny(clause, ONLY_WORDS)) {
        if (!rule.excludeFormats.includes(f)) rule.excludeFormats.push(f)
      } else if (!rule.formats.includes(f)) {
        rule.formats.push(f)
      }
    }
    matched = true
  }

  // Subtitles.
  if (/subtitle|subtitles|subs|caption|সাবটাইটেল|সাব/.test(clause)) {
    let lang: string | null = null
    for (const [word, code] of Object.entries(SUB_LANGS)) {
      if (clause.includes(word)) {
        lang = code
        break
      }
    }
    rule.subtitleLang = lang ?? '*'
    if (
      hasAny(clause, ['required', 'must', 'থাকতেই হবে', 'অবশ্যই', 'লাগবেই']) ||
      hasAny(clause, ONLY_WORDS)
    ) {
      rule.requireSubtitles = true
    }
    matched = true
  }

  // Count: "first 5", "top 10", "max 3", "শুধু ৫টা", "5 videos"…
  // The lookahead keeps "শুধু ৭২০পি" / "only 720p" from double-counting
  // the height number as a count.
  const countMatch = clause.match(
    /(?:first|top|max|maximum|only|শুধু|সর্বোচ্চ|প্রথম)\s*(\d+)(?!\d)(?!\s*(?:p|পি|kb|mb|gb|tb|কেবি|এমবি|জিবি|টিবি|%))|(\d+)\s*(?:videos?|items?|files?|টা|টি)/
  )
  if (countMatch) {
    const n = Number(countMatch[1] ?? countMatch[2])
    if (Number.isFinite(n) && n > 0) {
      rule.maxCount = n
      matched = true
    }
  }

  // Audio / video only.
  if (/\baudio\b|অডিও|গান/.test(clause) && hasAny(clause, [...ONLY_WORDS, 'mp3'])) {
    rule.audioOnly = true
    matched = true
  }
  if (/\bvideo\b|ভিডিও/.test(clause) && hasAny(clause, ONLY_WORDS)) {
    rule.videoOnly = true
    matched = true
  }

  // Keyword phrases without quotes: "containing X", "নামে X থাকলে",
  // "skip X", "without X", "X বাদে".
  const kwPatterns: { re: RegExp; exclude: boolean }[] = [
    { re: /(?:containing|contains|title has|named|নামে)\s+(.+)$/, exclude: false },
    { re: /(?:without|skip|exclude|বাদে|ছাড়া)\s+(.+)$/, exclude: true },
    { re: /^(.+?)\s+(?:বাদে|ছাড়া)$/, exclude: true }
  ]
  if (!quoted) {
    for (const { re, exclude } of kwPatterns) {
      const m = clause.match(re)
      if (m) {
        const kw = m[1].trim().replace(/\s+(থাকলে|থাকতে হবে)$/, '')
        if (kw && kw.length <= 80) {
          if (exclude) rule.excludeKeywords.push(kw)
          else rule.includeKeywords.push(kw)
          matched = true
        }
        break
      }
    }
  }

  return matched
}

/**
 * Parse a natural-language rule (English or Bangla, mixed is fine).
 * Clauses split on commas/semicolons/"and"/"আর"/"এবং"; anything the
 * grammar cannot read lands in `unparsed` — never silently dropped.
 */
export function parseBatchRule(text: string): BatchRule {
  const rule = emptyRule()
  const normalized = normalizeDigits(text)
  const clauses = normalized
    .split(/[,;]|\band\b|\bআর\b|\bএবং\b/i)
    .map((c) => c.trim())
    .filter((c) => c.length > 0)
  for (const clause of clauses) {
    if (!parseClause(clause, rule)) rule.unparsed.push(clause)
  }
  // "mp3 only" also means audio; keep both signals consistent.
  if (rule.formats.length > 0 && rule.formats.every((f) => ['mp3', 'm4a', 'flac', 'wav', 'ogg', 'opus', 'aac'].includes(f))) {
    rule.audioOnly = true
  }
  return rule
}

/**
 * Merge a model-produced rule into the local parse: the model may
 * only fill fields the local parser left empty, and clears the
 * unparsed fragments it claims to have consumed. Every value is
 * re-validated here — a model can never inject an out-of-range
 * constraint.
 */
export function mergeModelRule(local: BatchRule, model: unknown): BatchRule {
  const out: BatchRule = {
    ...local,
    formats: [...local.formats],
    excludeFormats: [...local.excludeFormats],
    includeKeywords: [...local.includeKeywords],
    excludeKeywords: [...local.excludeKeywords],
    unparsed: [...local.unparsed]
  }
  if (typeof model !== 'object' || model === null) return out
  const m = model as Record<string, unknown>
  const num = (v: unknown, min: number, max: number): number | null =>
    typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? Math.round(v) : null
  if (out.exactHeight === null) out.exactHeight = num(m.exactHeight, 144, 4320)
  if (out.maxHeight === null) out.maxHeight = num(m.maxHeight, 144, 4320)
  if (out.minHeight === null) out.minHeight = num(m.minHeight, 144, 4320)
  if (out.maxBytes === null) out.maxBytes = num(m.maxBytes, 1, 10_000_000_000_000)
  if (out.minBytes === null) out.minBytes = num(m.minBytes, 1, 10_000_000_000_000)
  if (out.maxCount === null) out.maxCount = num(m.maxCount, 1, 10_000)
  if (out.maxDurationSec === null) out.maxDurationSec = num(m.maxDurationSec, 1, 1_000_000)
  if (out.minDurationSec === null) out.minDurationSec = num(m.minDurationSec, 1, 1_000_000)
  if (Array.isArray(m.formats)) {
    for (const f of m.formats) {
      if (typeof f === 'string' && KNOWN_FORMATS.includes(f.toLowerCase())) {
        const fl = f.toLowerCase()
        if (!out.formats.includes(fl)) out.formats.push(fl)
      }
    }
  }
  if (Array.isArray(m.excludeFormats)) {
    for (const f of m.excludeFormats) {
      if (typeof f === 'string' && KNOWN_FORMATS.includes(f.toLowerCase())) {
        const fl = f.toLowerCase()
        if (!out.excludeFormats.includes(fl)) out.excludeFormats.push(fl)
      }
    }
  }
  if (out.subtitleLang === null && typeof m.subtitleLang === 'string') {
    const code = m.subtitleLang.toLowerCase().slice(0, 8)
    if (/^[a-z*][a-z-]*$/.test(code)) out.subtitleLang = code
  }
  if (m.requireSubtitles === true && out.subtitleLang !== null) out.requireSubtitles = true
  if (m.audioOnly === true) out.audioOnly = true
  if (m.videoOnly === true) out.videoOnly = true
  const kws = (v: unknown): string[] =>
    Array.isArray(v)
      ? v.filter((k): k is string => typeof k === 'string' && k.trim().length > 0).map((k) => k.trim().toLowerCase().slice(0, 80))
      : []
  for (const k of kws(m.includeKeywords)) if (!out.includeKeywords.includes(k)) out.includeKeywords.push(k)
  for (const k of kws(m.excludeKeywords)) if (!out.excludeKeywords.includes(k)) out.excludeKeywords.push(k)
  // The model consumed the leftovers only when it actually added a
  // constraint the local parse lacked.
  const addedSomething = JSON.stringify({ ...out, unparsed: [] }) !== JSON.stringify({ ...local, unparsed: [] })
  if (addedSomething) out.unparsed = []
  return out
}

/** Judge one item against the rule. Reasons are i18n keys. */
export function judgeItem(rule: BatchRule, item: RuleItem): { match: boolean; reasons: string[] } {
  const reasons: string[] = []
  const title = item.title.toLowerCase()

  if (rule.audioOnly && item.kind && item.kind !== 'audio') reasons.push('rule.reason.kind')
  if (rule.videoOnly && item.kind && item.kind !== 'video') reasons.push('rule.reason.kind')

  const heights = (item.heights ?? []).filter((h) => h > 0)
  if (heights.length > 0) {
    if (rule.exactHeight !== null && !heights.includes(rule.exactHeight)) {
      reasons.push('rule.reason.height')
    }
    if (rule.maxHeight !== null && Math.min(...heights) > rule.maxHeight) {
      reasons.push('rule.reason.height')
    }
    if (rule.minHeight !== null && Math.max(...heights) < rule.minHeight) {
      reasons.push('rule.reason.height')
    }
  }

  if (item.sizeBytes !== null && item.sizeBytes !== undefined && item.sizeBytes > 0) {
    if (rule.maxBytes !== null && item.sizeBytes > rule.maxBytes) reasons.push('rule.reason.size')
    if (rule.minBytes !== null && item.sizeBytes < rule.minBytes) reasons.push('rule.reason.size')
  }

  if (item.durationSec !== null && item.durationSec !== undefined && item.durationSec > 0) {
    if (rule.maxDurationSec !== null && item.durationSec > rule.maxDurationSec) {
      reasons.push('rule.reason.duration')
    }
    if (rule.minDurationSec !== null && item.durationSec < rule.minDurationSec) {
      reasons.push('rule.reason.duration')
    }
  }

  const ext = (item.ext ?? '').toLowerCase().replace(/^\./, '')
  if (ext) {
    if (rule.formats.length > 0 && !rule.formats.includes(ext)) reasons.push('rule.reason.format')
    if (rule.excludeFormats.includes(ext)) reasons.push('rule.reason.format')
  }

  if (rule.subtitleLang !== null) {
    const subs = [...(item.subtitleLangs ?? []), ...(item.autoCaptionLangs ?? [])].map((s) =>
      s.toLowerCase()
    )
    const known = item.subtitleLangs !== undefined || item.autoCaptionLangs !== undefined
    if (known) {
      const has =
        rule.subtitleLang === '*'
          ? subs.length > 0
          : subs.some((s) => s === rule.subtitleLang || s.startsWith(`${rule.subtitleLang}-`))
      if (!has && rule.requireSubtitles) reasons.push('rule.reason.subtitle')
    }
  }

  if (rule.includeKeywords.length > 0 && !rule.includeKeywords.some((k) => title.includes(k))) {
    reasons.push('rule.reason.keyword')
  }
  if (rule.excludeKeywords.some((k) => title.includes(k))) reasons.push('rule.reason.keyword')

  return { match: reasons.length === 0, reasons }
}

/**
 * Apply the rule to a list: per-item verdicts, then maxCount trims
 * the matched set (later matches get the count reason).
 */
export function applyBatchRule(rule: BatchRule, items: RuleItem[]): RuleVerdict[] {
  const verdicts = items.map((item) => {
    const v = judgeItem(rule, item)
    return { id: item.id, match: v.match, reasons: v.reasons }
  })
  if (rule.maxCount !== null) {
    let kept = 0
    for (const v of verdicts) {
      if (!v.match) continue
      kept++
      if (kept > rule.maxCount) {
        v.match = false
        v.reasons = [...v.reasons, 'rule.reason.count']
      }
    }
  }
  return verdicts
}
