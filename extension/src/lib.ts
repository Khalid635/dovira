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

/**
 * True only for a click the browser itself generated from real user
 * input. Page JavaScript can dispatch synthetic clicks on the floating
 * Download button (it lives in the light DOM), and those carry
 * `isTrusted === false` — the button must ignore them, or any page the
 * content script runs on could trigger a download request (with the
 * user's cookies attached) without the user touching anything.
 */
export function isTrustedUserClick(event: { isTrusted?: boolean }): boolean {
  return event.isTrusted === true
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
 * A bare origin — scheme + host with no path or query
 * ("https://www.facebook.com/"). It is a site's homepage, never a
 * video link: sending one to the app can only fail ("Unsupported
 * URL"), so the takeover must resolve a real media URL or send
 * nothing. Found live 2026-12-06: on Facebook the SPA keeps the
 * address bar at the origin while a reel plays in an overlay, and
 * the old page-URL fallback sent exactly that.
 */
export function isBareOriginUrl(url: string): boolean {
  try {
    const u = new URL(url)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false
    return (u.pathname === '' || u.pathname === '/') && u.search === ''
  } catch {
    return false
  }
}

/** Host with the usual SPA subdomains stripped, for family matching. */
export function hostFamily(hostname: string): string {
  return hostname.replace(/^(www|m|web|mobile|music)\./, '')
}

function hostIs(hostname: string, domain: string): boolean {
  return hostname === domain || hostname.endsWith('.' + domain)
}

/**
 * Hosts whose pages are SPAs: the address bar often shows the feed /
 * timeline root while a video plays, so only a URL matching the
 * site's video pattern counts as a video page there.
 */
export function isSpaVideoHost(url: string): boolean {
  try {
    const h = new URL(url).hostname
    return (
      hostIs(h, 'facebook.com') ||
      hostIs(h, 'fb.watch') ||
      hostIs(h, 'instagram.com') ||
      hostIs(h, 'youtube.com') ||
      hostIs(h, 'youtu.be') ||
      hostIs(h, 'tiktok.com') ||
      hostIs(h, 'x.com') ||
      hostIs(h, 'twitter.com') ||
      hostIs(h, 'reddit.com') ||
      hostIs(h, 'vimeo.com') ||
      hostIs(h, 'dailymotion.com') ||
      hostIs(h, 'dai.ly') ||
      hostIs(h, 'twitch.tv')
    )
  } catch {
    return false
  }
}

/**
 * How directly a URL points at a watchable video: 0 = the video page
 * itself (watch / reel / videos), 1 = a post page that carries the
 * video (Facebook feed permalinks — yt-dlp resolves the video from
 * the post), null = not a media page. Known SPA hosts must match
 * their patterns; any other host counts at rank 0 when the URL goes
 * past the bare origin.
 *
 * Facebook feed video posts permalink to /posts/<id> (the timestamp
 * anchor), /groups/<id>/permalink/<id>, or story.php?story_fbid= —
 * never to /videos/<id> unless the post is a video upload — so
 * post-level URLs must resolve, ranked below direct video links
 * when both sit in the same post (2026-12-06: feed video posts
 * could not be downloaded at all, reels worked).
 */
export function videoPageUrlRank(url: string): 0 | 1 | null {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return null
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
  if (isBareOriginUrl(url)) return null
  const h = u.hostname
  const path = u.pathname
  if (hostIs(h, 'fb.watch')) return path.length > 1 ? 0 : null
  if (hostIs(h, 'facebook.com')) {
    if (/^\/watch\/?$/.test(path) && u.searchParams.has('v')) return 0
    if (/^\/watch\/(live|v)\//.test(path)) return 0
    if (/^\/reel\/[^/]+/.test(path)) return 0
    if (/\/videos\/\d+/.test(path)) return 0
    if (/^\/share\/(r|v)\//.test(path)) return 0
    if (/\/posts\/[^/?#]+/.test(path)) return 1
    if (/\/permalink\/\d+/.test(path)) return 1
    if (/^\/(story|permalink)\.php$/.test(path) && u.searchParams.has('story_fbid')) return 1
    if (/^\/share\/p\//.test(path)) return 1
    return null
  }
  if (hostIs(h, 'instagram.com')) return /^\/(reel|reels|p|tv)\/[^/]+/.test(path) ? 0 : null
  if (hostIs(h, 'youtu.be')) return path.length > 1 ? 0 : null
  if (hostIs(h, 'youtube.com')) {
    if (/^\/watch\/?$/.test(path) && u.searchParams.has('v')) return 0
    if (/^\/(shorts|live)\/[^/]+/.test(path)) return 0
    return null
  }
  if (hostIs(h, 'tiktok.com')) {
    if (/\/video\/\d+/.test(path)) return 0
    if (/^\/@[^/]+\/(video|photo)\/\d+/.test(path)) return 0
    if (/^\/(v|t)\//.test(path)) return 0
    return null
  }
  if (hostIs(h, 'x.com') || hostIs(h, 'twitter.com')) return /\/status\/\d+/.test(path) ? 0 : null
  if (hostIs(h, 'reddit.com')) return /\/comments\/[a-z0-9]+/.test(path) ? 0 : null
  if (hostIs(h, 'vimeo.com')) return /^\/\d+/.test(path) || /\/video\/\d+/.test(path) ? 0 : null
  if (hostIs(h, 'dai.ly')) return path.length > 1 ? 0 : null
  if (hostIs(h, 'dailymotion.com')) return /^\/video\/[^/]+/.test(path) ? 0 : null
  if (hostIs(h, 'twitch.tv')) {
    if (/^\/videos\/\d+/.test(path)) return 0
    if (/\/clip\//.test(path)) return 0
    if (h.startsWith('clips.') && path.length > 1) return 0
    return null
  }
  // Generic page: anything past the bare origin can be a media page.
  return path.length > 1 || u.search !== '' ? 0 : null
}

/**
 * Does this URL point at a watchable media page (not a feed, profile,
 * or homepage)? Known SPA hosts must match their video patterns;
 * any other host counts when the URL goes past the bare origin.
 */
export function isVideoPageUrl(url: string): boolean {
  return videoPageUrlRank(url) !== null
}

export interface VideoPageCandidates {
  pageUrl: string
  /**
   * Anchor hrefs inside the clicked video's own post card (feed
   * layouts), nearest first. Checked before anchorHrefs: a neighbor
   * post's direct video link must never beat the clicked post's
   * permalink.
   */
  postAnchorHrefs?: (string | null | undefined)[]
  /** Anchor hrefs near the clicked video, nearest first. */
  anchorHrefs?: (string | null | undefined)[]
  ogUrl?: string | null
  canonicalUrl?: string | null
  /** Facebook data-video-id found on/near the video element. */
  dataVideoId?: string | null
}

function sameSiteFamily(a: string, b: string): boolean {
  try {
    return hostFamily(new URL(a).hostname) === hostFamily(new URL(b).hostname)
  } catch {
    return false
  }
}

/**
 * Resolve the canonical media page URL for a clicked video. Order:
 * the page URL itself when it already points at the video (SPA hosts
 * must match their video pattern), then anchors inside the clicked
 * post card, then other nearby anchors — within each tier the most
 * direct video link wins (videoPageUrlRank; ties keep list order,
 * nearest first) — then og:url / canonical, then a Facebook
 * data-video-id. On generic sites the page URL is trusted whenever
 * it goes past the bare origin. Returns null when nothing resolves
 * — the caller must not send a bare origin instead.
 */
export function resolveVideoPageUrl(c: VideoPageCandidates): string | null {
  const page = c.pageUrl
  const spa = isSpaVideoHost(page)
  if (spa && isVideoPageUrl(page)) return page
  const pick = (hrefs: (string | null | undefined)[] | undefined): string | null => {
    let best: string | null = null
    let bestRank = Number.POSITIVE_INFINITY
    for (const href of hrefs ?? []) {
      if (!href || !sameSiteFamily(href, page)) continue
      const rank = videoPageUrlRank(href)
      if (rank === null || rank >= bestRank) continue
      best = href
      bestRank = rank
      if (rank === 0) break
    }
    return best
  }
  const fromPost = pick(c.postAnchorHrefs)
  if (fromPost) return fromPost
  const fromAnchors = pick(c.anchorHrefs)
  if (fromAnchors) return fromAnchors
  for (const meta of [c.ogUrl, c.canonicalUrl]) {
    if (meta && isVideoPageUrl(meta) && sameSiteFamily(meta, page)) return meta
  }
  if (c.dataVideoId && /^\d+$/.test(c.dataVideoId)) {
    try {
      if (hostIs(new URL(page).hostname, 'facebook.com')) {
        return `https://www.facebook.com/watch?v=${c.dataVideoId}`
      }
    } catch {
      // fall through
    }
  }
  if (!spa && !isBareOriginUrl(page) && isSupportedUrl(page)) return page
  return null
}

export interface SniffedLike {
  url: string
  kind: string
  lastSeenAt?: number
}

/**
 * Best sniffed media URL for the takeover fallback: adaptive
 * manifests (HLS/DASH) first, then plain video files, most recently
 * seen within each rank. Segments, audio, images, and subtitles are
 * never picked — a manifest or a whole file is what the app can use.
 */
export function pickSniffedMediaUrl(resources: SniffedLike[]): string | null {
  const rank = (k: string): number => (k === 'hls' || k === 'dash' ? 0 : k === 'video' ? 1 : 2)
  const usable = resources.filter((r) => rank(r.kind) < 2 && isSupportedUrl(r.url))
  usable.sort((a, b) => rank(a.kind) - rank(b.kind) || (b.lastSeenAt ?? 0) - (a.lastSeenAt ?? 0))
  return usable[0]?.url ?? null
}

/**
 * Which URL to send for a hovered video. A real http(s) media URL
 * (direct <video src> or <source>) goes as-is; anything else — blob:
 * URLs on YouTube etc., data: URLs, no src at all — resolves the
 * media PAGE URL, which yt-dlp resolves. Returns null when the page
 * URL cannot be trusted as a video link (bare origin, SPA feed
 * root): the caller then tries DOM/sniff resolution and finally
 * shows its no-link state instead of sending a doomed URL.
 */
export function pickVideoDownloadUrl(
  srcs: (string | null | undefined)[],
  pageUrl: string
): string | null {
  for (const src of srcs) {
    if (src && isRealMediaUrl(src)) return src
  }
  return resolveVideoPageUrl({ pageUrl })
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

const VIDEO_EXTS = new Set([
  'mp4',
  'm4v',
  'webm',
  'mov',
  'mkv',
  'avi',
  'flv',
  'wmv',
  '3gp',
  'mpg',
  'mpeg'
])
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
export function addSniffed(list: SniffedResource[], next: SniffedResource): SniffedResource[] {
  const out = list.map((r) =>
    r.url === next.url
      ? {
          ...r,
          lastSeenAt: next.lastSeenAt,
          size: r.size ?? next.size,
          contentType: r.contentType ?? next.contentType
        }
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
