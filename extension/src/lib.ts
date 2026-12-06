/**
 * Shared pure helpers for the DOVIRA browser extension (popup, options,
 * and the Node harness). No chrome.* APIs here — nothing in this file
 * touches the browser, so it can be unit-tested with plain Node.
 *
 * NOTE: background.ts is deliberately self-contained (MV3 service
 * workers cannot reliably import ES modules across Chrome/Firefox), so
 * it carries its own small copies of formatNetscapeCookies and the
 * fetch-error mapping. This file is the source of truth — keep them in
 * sync when either changes.
 */

export interface ExtCookie {
  domain: string
  hostOnly: boolean
  path: string
  secure: boolean
  expirationDate?: number
  name: string
  value: string
}

/** Only these schemes ever reach the app. */
export function isSupportedUrl(url: string): boolean {
  if (typeof url !== 'string' || url.length === 0 || url.length > 4096) return false
  try {
    const u = new URL(url)
    return u.protocol === 'http:' || u.protocol === 'https:' || u.protocol === 'magnet:'
  } catch {
    return false
  }
}

/** Host only — the query string (tokens, session ids) is never logged. */
export function maskUrlForLog(url: string): string {
  try {
    const u = new URL(url)
    return `${u.protocol}//${u.host}${u.pathname}`
  } catch {
    return '(invalid url)'
  }
}

/**
 * chrome.cookies.Cookie[] → Netscape cookies.txt text (the format
 * yt-dlp's --cookies reads). Tabs separate the seven fields; `#HttpOnly_`
 * prefixes a host-only cookie's domain line, matching curl's format.
 */
export function formatNetscapeCookies(cookies: ExtCookie[]): string {
  const lines: string[] = ['# Netscape HTTP Cookie File', '# DOVIRA extension — per-link cookies']
  for (const c of cookies) {
    if (!c.name || /[\t\r\n]/.test(c.name) || /[\t\r\n]/.test(c.value)) continue
    const domain = c.hostOnly ? `#HttpOnly_${c.domain}` : c.domain
    const expires = c.expirationDate ? Math.floor(c.expirationDate) : 0
    lines.push(
      [
        domain,
        'TRUE',
        c.path || '/',
        c.secure ? 'TRUE' : 'FALSE',
        String(expires),
        c.name,
        c.value
      ].join('\t')
    )
  }
  return lines.join('\n') + '\n'
}

/**
 * Map a failed Local API call to a stable key. A network error (the app
 * is closed, or the port is wrong) is 'app-not-running'; a 401 is
 * 'unauthorized' (wrong token — re-pair); anything else is 'failed'.
 */
export function apiErrorMessage(err: unknown): 'app-not-running' | 'unauthorized' | 'failed' {
  if (err instanceof Response) {
    return err.status === 401 ? 'unauthorized' : 'failed'
  }
  if (err instanceof Error) {
    // fetch() throws TypeError on connection refused / DNS failure.
    if (err.name === 'TypeError') return 'app-not-running'
  }
  return 'failed'
}

// --- IDM-style floating button (next-level) ---------------------------
// Pure helpers for the hover-over-video button. content.ts carries its
// own copies (MV3 content scripts cannot import ES modules) — this
// file is the source of truth, keep them in sync.

/** Ignore videos smaller than a real player / ad slot. */
export const MIN_VIDEO_WIDTH = 200
export const MIN_VIDEO_HEIGHT = 120
/** Ignore clips shorter than this (when the duration is known). */
export const MIN_VIDEO_DURATION_SECONDS = 3

const MEDIA_EXTENSIONS = new Set([
  'mp4',
  'm4v',
  'webm',
  'mov',
  'mkv',
  'avi',
  'mp3',
  'm4a',
  'ogg',
  'ogv',
  'wav',
  'flac'
])

function isRealMediaUrl(url: string): boolean {
  try {
    const u = new URL(url)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false
    const ext = u.pathname.split('.').pop()?.toLowerCase() ?? ''
    return MEDIA_EXTENSIONS.has(ext)
  } catch {
    return false
  }
}

/**
 * Which URL to send for a hovered video. A real http(s) media URL
 * (direct <video src> or <source>) goes as-is; anything else — blob:
 * URLs on YouTube etc., data: URLs, no src at all — falls back to the
 * PAGE URL, which yt-dlp resolves.
 */
export function pickVideoDownloadUrl(srcs: (string | null | undefined)[], pageUrl: string): string {
  for (const src of srcs) {
    if (src && isRealMediaUrl(src)) return src
  }
  return pageUrl
}

/**
 * A video is worth a floating button when it is big enough to be a
 * real player and, when its duration is known, not a few-second clip.
 * Live streams (NaN / Infinity duration) are never skipped.
 */
export function isDownloadableVideo(input: {
  width: number
  height: number
  duration: number
}): boolean {
  if (input.width < MIN_VIDEO_WIDTH || input.height < MIN_VIDEO_HEIGHT) return false
  if (Number.isFinite(input.duration) && input.duration < MIN_VIDEO_DURATION_SECONDS) return false
  return true
}


// --- v1.7: media sniffing core --------------------------------------
// Pure classification/grouping for resources the background worker
// observes via chrome.webRequest. No chrome.* here — unit-tested with
// plain Node. background.ts carries a minimal copy of classifyResource
// (self-contained service worker); keep the two in sync.

export type SniffKind = 'video' | 'audio' | 'hls' | 'dash' | 'image' | 'subtitle' | 'segment'

export interface SniffedResource {
  url: string
  kind: SniffKind
  contentType: string | null
  /** Bytes when the server reported a length (Content-Range total wins). */
  size: number | null
  firstSeenAt: number
  lastSeenAt: number
}

export interface DisplayResource extends SniffedResource {
  /** Segments folded into this manifest (0 for non-manifests). */
  segmentCount: number
  /** '1920×1080' / '720p' when the URL itself carries it, else null. */
  resolution: string | null
}

/** Per-tab cap — a long-lived tab must not grow the list forever. */
export const MAX_SNIFFED_PER_TAB = 100

const VIDEO_EXTS = new Set(['mp4', 'm4v', 'webm', 'mov', 'mkv', 'avi', 'flv', 'wmv', '3gp', 'mpg', 'mpeg'])
const AUDIO_EXTS = new Set(['mp3', 'm4a', 'aac', 'ogg', 'opus', 'wav', 'flac'])
const IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'avif', 'svg', 'bmp'])
const SUBTITLE_EXTS = new Set(['vtt', 'srt', 'ass', 'ttml'])
const SEGMENT_EXTS = new Set(['ts', 'm4s', 'cmfv', 'cmfa', 'm2ts'])
const SEGMENT_NAME = /(seg|segment|chunk|frag|fragment|part)[-_.]?\d+/i

function extOf(pathname: string): string {
  const seg = pathname.split('/').pop() ?? ''
  const dot = seg.lastIndexOf('.')
  return dot > 0 ? seg.slice(dot + 1).toLowerCase() : ''
}

/**
 * Classify one observed response. Extension first (it is the strongest
 * signal for manifests/segments), then content-type. Returns null for
 * anything that is not downloadable media — pages, scripts, XHR JSON,
 * fonts, and sub-2KB noise (tracking pixels, icons) never list.
 */
export function classifyResource(
  url: string,
  contentType: string | null,
  size: number | null
): SniffKind | null {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return null
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
  const ext = extOf(u.pathname)
  const ct = (contentType ?? '').toLowerCase()
  // Manifests and subtitles are legitimately tiny (a 200-byte .m3u8 is
  // normal) — the noise floor below applies to media files only.
  if (ext === 'm3u8' || ct.includes('mpegurl')) return 'hls'
  if (ext === 'mpd' || ct.includes('dash+xml')) return 'dash'
  if (SUBTITLE_EXTS.has(ext) || ct.includes('text/vtt')) return 'subtitle'
  if (size !== null && size < 2048) return null
  if (SEGMENT_EXTS.has(ext) || ct.includes('video/mp2t')) return 'segment'
  if (VIDEO_EXTS.has(ext) || AUDIO_EXTS.has(ext)) {
    const name = u.pathname.split('/').pop() ?? ''
    if (SEGMENT_NAME.test(name)) return 'segment'
    return VIDEO_EXTS.has(ext) ? 'video' : 'audio'
  }
  if (IMAGE_EXTS.has(ext) || ct.startsWith('image/')) return 'image'
  if (ct.startsWith('video/')) return 'video'
  if (ct.startsWith('audio/')) return 'audio'
  return null
}

/** '1920×1080' or '720p' when the URL carries it; never guessed. */
export function extractResolution(url: string): string | null {
  const dim = /(\d{3,4})x(\d{3,4})/.exec(url)
  if (dim) return `${dim[1]}×${dim[2]}`
  const p = /(?:^|[^0-9])(144|240|360|480|540|720|1080|1440|2160)p(?:[^0-9]|$)/.exec(url)
  return p ? `${p[1]}p` : null
}

/**
 * Add one observed resource to a tab list: dedupe by URL (a later
 * sighting refreshes lastSeenAt and fills a missing size), cap the
 * list (manifests and direct media outrank segments and images when
 * evicting). Pure — returns a new array.
 */
export function addSniffed(
  list: SniffedResource[],
  next: SniffedResource
): SniffedResource[] {
  const out = list.map((r) =>
    r.url === next.url
      ? { ...r, lastSeenAt: next.lastSeenAt, size: r.size ?? next.size, contentType: r.contentType ?? next.contentType }
      : r
  )
  if (!out.some((r) => r.url === next.url)) out.push(next)
  if (out.length <= MAX_SNIFFED_PER_TAB) return out
  const rank = (k: SniffKind): number =>
    k === 'hls' || k === 'dash' ? 0 : k === 'segment' ? 3 : k === 'image' ? 2 : 1
  return [...out]
    .sort((a, b) => rank(a.kind) - rank(b.kind) || a.firstSeenAt - b.firstSeenAt)
    .slice(0, MAX_SNIFFED_PER_TAB)
    .sort((a, b) => a.firstSeenAt - b.firstSeenAt)
}

function dirOf(url: string): string {
  try {
    const u = new URL(url)
    return `${u.origin}${u.pathname.slice(0, u.pathname.lastIndexOf('/') + 1)}`
  } catch {
    return ''
  }
}

/**
 * Fold segments into their manifest (same origin + directory, or the
 * manifest's directory prefixes the segment's). Orphan segments are
 * not listed individually. Display order: manifests first, then
 * video, audio, subtitles, images — each by first sighting.
 */
export function groupResources(list: SniffedResource[]): DisplayResource[] {
  const manifests = list.filter((r) => r.kind === 'hls' || r.kind === 'dash')
  const counts = new Map<string, number>()
  for (const seg of list) {
    if (seg.kind !== 'segment') continue
    const segDir = dirOf(seg.url)
    const owner = manifests.find((m) => {
      const md = dirOf(m.url)
      return md !== '' && (segDir === md || segDir.startsWith(md))
    })
    if (owner) counts.set(owner.url, (counts.get(owner.url) ?? 0) + 1)
  }
  const order: Record<SniffKind, number> = {
    hls: 0,
    dash: 0,
    video: 1,
    audio: 2,
    subtitle: 3,
    image: 4,
    segment: 5
  }
  return list
    .filter((r) => r.kind !== 'segment')
    .map((r) => ({
      ...r,
      segmentCount: counts.get(r.url) ?? 0,
      resolution: extractResolution(r.url)
    }))
    .sort((a, b) => order[a.kind] - order[b.kind] || a.firstSeenAt - b.firstSeenAt)
}

/** Badge number: downloadable media items (images excluded). */
export function badgeCount(list: SniffedResource[]): number {
  return groupResources(list).filter((r) => r.kind !== 'image').length
}
