/**
 * IDM-style floating download button (next-level).
 *
 * Hover any <video> on the page and a small "Download" button appears
 * floating over its top-right corner, exactly like IDM. Clicking it
 * sends that video to the DOVIRA app via the background service worker
 * — the content script never calls the Local API directly, because its
 * Origin would be the page's origin and the API rejects web-page
 * origins.
 *
 * Blob URLs (YouTube etc.) cannot be downloaded directly, so the PAGE
 * URL is sent instead — yt-dlp resolves the video from it. A real
 * http(s) media URL (direct <video src> or <source>) is sent as-is.
 *
 * Clicking opens the app's Add dialog with this video's formats
 * loading in the background, so the user picks Video quality or
 * Audio (MP3) before the download starts — the button no longer
 * starts the download at once with defaults (2026-11-24: no
 * quality/audio choice that way). A playlist URL opens the dialog
 * too, so entries can be picked.
 * Tiny videos/ads are ignored (under ~200x120, or under ~3s when the
 * duration is known; live streams are never skipped).
 *
 * The button never touches page layout: one shared fixed-position
 * element that tracks the hovered video (recomputed on scroll/resize/
 * fullscreen), no wrapper, no DOM changes to the page itself. In
 * fullscreen it moves inside the fullscreen element so it stays
 * visible. It hides 250ms after the mouse leaves, so video controls
 * are never blocked for long. Videos inside iframes are NOT covered —
 * the content script runs in the top frame only.
 *
 * Not paired yet? Clicking shows "Pair DOVIRA" — the next click opens
 * the extension Options page. The app owns the on/off switch
 * (Settings > Setup & diagnostics, ON by default); a missing storage
 * key means "never synced yet" and is treated as ON.
 *
 * MV3 content scripts cannot import ES modules, so the pure helpers
 * (pickVideoDownloadUrl / isDownloadableVideo / the URL-resolution
 * chain) are duplicated here from lib.ts — lib.ts is the source of
 * truth, keep them in sync (tests/extension-lib.test.ts drift-guards
 * the copies).
 *
 * One click must land the CORRECT media URL in the app: blob/MSE
 * videos resolve through resolveClickUrl (media src → media page URL
 * from the DOM → sniffed manifest/media), and a bare origin
 * (facebook.com/ and friends) is never sent.
 * chrome.* types come from ./chrome.d.ts (included via tsconfig).
 */

const BUTTON_ID = 'dovira-float-btn'
const MIN_VIDEO_WIDTH = 200
const MIN_VIDEO_HEIGHT = 120
const MIN_VIDEO_DURATION_SECONDS = 3
const HIDE_DELAY_MS = 250
const FEEDBACK_MS = 2500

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

function isBareOriginUrl(url: string): boolean {
  try {
    const u = new URL(url)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false
    return (u.pathname === '' || u.pathname === '/') && u.search === ''
  } catch {
    return false
  }
}

// Duplicated from lib.ts (MV3 content scripts cannot import modules).
// Page JS can dispatch synthetic clicks on our light-DOM button; those
// carry isTrusted === false and must never start a download request.
function isTrustedUserClick(event: MouseEvent): boolean {
  return event.isTrusted === true
}

function hostFamily(hostname: string): string {
  return hostname.replace(/^(www|m|web|mobile|music)\./, '')
}

function hostIs(hostname: string, domain: string): boolean {
  return hostname === domain || hostname.endsWith('.' + domain)
}

function isSpaVideoHost(url: string): boolean {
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

// Mirror of lib.ts videoPageUrlRank — keep in sync (drift-guarded).
// Rank 0 = the video page itself, 1 = a Facebook post page carrying
// the video (feed permalinks: /posts/<id>, story.php?story_fbid=),
// null = not a media page.
function videoPageUrlRank(url: string): 0 | 1 | null {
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
  return path.length > 1 || u.search !== '' ? 0 : null
}

function isVideoPageUrl(url: string): boolean {
  return videoPageUrlRank(url) !== null
}

function sameSiteFamily(a: string, b: string): boolean {
  try {
    return hostFamily(new URL(a).hostname) === hostFamily(new URL(b).hostname)
  } catch {
    return false
  }
}

interface VideoPageCandidates {
  pageUrl: string
  postAnchorHrefs?: (string | null | undefined)[]
  anchorHrefs?: (string | null | undefined)[]
  ogUrl?: string | null
  canonicalUrl?: string | null
  dataVideoId?: string | null
}

function resolveVideoPageUrl(c: VideoPageCandidates): string | null {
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
  if (!spa && !isBareOriginUrl(page)) {
    try {
      const u = new URL(page)
      if (u.protocol === 'http:' || u.protocol === 'https:') return page
    } catch {
      // fall through
    }
  }
  return null
}

function pickVideoDownloadUrl(srcs: (string | null | undefined)[], pageUrl: string): string | null {
  for (const src of srcs) {
    if (src && isRealMediaUrl(src)) return src
  }
  return resolveVideoPageUrl({ pageUrl })
}

/**
 * The post card enclosing an element on a feed layout (Facebook
 * role=article / FeedUnit pagelets, generic <article>). Permalink
 * resolution scopes to this container: on a news feed the clicked
 * video's own timestamp permalink sits inside its post card, while
 * the feed-level ancestors also hold every neighbor post's links.
 */
function findPostContainer(el: Element): Element | null {
  return (
    el.closest('[role="article"]') ??
    el.closest('[data-pagelet^="FeedUnit"]') ??
    el.closest('article')
  )
}

/**
 * Permalink anchors inside the clicked video's own post card — the
 * timestamp link (/posts/<id>, story.php) and any direct video link
 * the post carries. This tier resolves before the wider ancestor
 * walk, so a neighbor post's /videos/ link can never beat the
 * clicked post's own permalink (2026-12-06 feed report).
 */
function collectPostAnchorHrefs(video: HTMLVideoElement): string[] {
  const container = findPostContainer(video)
  if (!container) return []
  const out: string[] = []
  for (const a of container.querySelectorAll('a[href]')) {
    const href = (a as HTMLAnchorElement).href
    if (href && isVideoPageUrl(href) && !out.includes(href)) out.push(href)
    if (out.length >= 24) break
  }
  return out
}

/**
 * Anchor hrefs around the clicked video, nearest first: the wrapping
 * link, then each ancestor's subtree in turn. Anchors belonging to a
 * DIFFERENT post card are skipped — once the walk reaches feed-level
 * ancestors, neighboring posts' permalinks are in scope and would
 * resolve the wrong video.
 */
function collectAnchorHrefs(video: HTMLVideoElement): string[] {
  const out: string[] = []
  const wrap = video.closest('a[href]') as HTMLAnchorElement | null
  if (wrap?.href) out.push(wrap.href)
  let el: Element | null = video
  for (let depth = 0; depth < 12 && el; depth++) {
    for (const a of el.querySelectorAll('a[href]')) {
      const href = (a as HTMLAnchorElement).href
      if (!href || !isVideoPageUrl(href) || out.includes(href)) continue
      const owner = findPostContainer(a)
      if (owner && !owner.contains(video)) continue
      out.push(href)
      if (out.length >= 24) return out
    }
    el = el.parentElement
  }
  return out
}

function metaContent(selector: string): string | null {
  const el = document.querySelector(selector)
  const v = el?.getAttribute('content') ?? el?.getAttribute('href')
  return v && v.trim() !== '' ? v : null
}

function findDataVideoId(video: HTMLVideoElement): string | null {
  const own = video.getAttribute('data-video-id')
  if (own) return own
  return video.closest('[data-video-id]')?.getAttribute('data-video-id') ?? null
}

/**
 * One-click resolution chain: real media src → resolved media page
 * URL (page/anchors/og/canonical/data-video-id) → the tab's sniffed
 * manifest/media URL from the background worker → null (the caller
 * shows the no-link state; a bare origin is never sent).
 */
async function resolveClickUrl(video: HTMLVideoElement): Promise<string | null> {
  const srcs: (string | null | undefined)[] = [video.currentSrc, video.src]
  for (const source of video.querySelectorAll('source')) {
    srcs.push(source.src)
  }
  // Real media src, or a page URL that already points at the video.
  const picked = pickVideoDownloadUrl(srcs, location.href)
  if (picked) return picked
  // SPA root / feed: resolve the clicked video's permalink from the DOM.
  const resolved = resolveVideoPageUrl({
    pageUrl: location.href,
    postAnchorHrefs: collectPostAnchorHrefs(video),
    anchorHrefs: collectAnchorHrefs(video),
    ogUrl: metaContent('meta[property="og:url"]'),
    canonicalUrl: metaContent('link[rel="canonical"]'),
    dataVideoId: findDataVideoId(video)
  })
  if (resolved) return resolved
  try {
    const r = (await chrome.runtime.sendMessage({ type: 'dovira-resolve-sniffed' })) as
      { ok?: boolean; url?: string } | undefined
    if (r?.ok && typeof r.url === 'string' && r.url !== '') return r.url
  } catch {
    // Background unreachable — fall through to the no-link state.
  }
  return null
}

function isDownloadableVideo(video: HTMLVideoElement): boolean {
  const rect = video.getBoundingClientRect()
  if (rect.width < MIN_VIDEO_WIDTH || rect.height < MIN_VIDEO_HEIGHT) return false
  if (Number.isFinite(video.duration) && video.duration < MIN_VIDEO_DURATION_SECONDS) return false
  return true
}

// One shared button for the whole page — created lazily, reused for
// every video, so hover never allocates DOM.
let button: HTMLButtonElement | null = null
let label: HTMLSpanElement | null = null
let currentVideo: HTMLVideoElement | null = null
let hideTimer: ReturnType<typeof setTimeout> | undefined
let feedbackTimer: ReturnType<typeof setTimeout> | undefined
let needsPair = false

function createButton(): HTMLButtonElement {
  const btn = document.createElement('button')
  btn.id = BUTTON_ID
  btn.type = 'button'
  btn.setAttribute('aria-label', 'Download this video with DOVIRA')
  btn.style.cssText =
    'position:fixed;z-index:2147483647;display:none;align-items:center;gap:6px;' +
    'cursor:pointer;border:0;border-radius:999px;background:#0f1115;color:#e7e9ee;' +
    'font-size:13px;font-weight:600;font-family:system-ui,sans-serif;' +
    'padding:7px 12px;box-shadow:0 4px 16px rgba(0,0,0,0.45);'
  btn.innerHTML =
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#5b8cff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12"/><path d="m6 11 6 6 6-6"/><path d="M4 21h16"/></svg>'
  const span = document.createElement('span')
  span.textContent = 'Download'
  btn.appendChild(span)
  label = span

  btn.addEventListener('mouseenter', () => {
    if (hideTimer !== undefined) {
      clearTimeout(hideTimer)
      hideTimer = undefined
    }
  })
  btn.addEventListener('mouseleave', scheduleHide)
  btn.addEventListener('click', onButtonClick)
  return btn
}

function setButtonState(text: string, disabled: boolean): void {
  if (label) label.textContent = text
  if (button) button.disabled = disabled
}

function showDefault(): void {
  needsPair = false
  setButtonState('Download', false)
}

function onButtonClick(event: MouseEvent): void {
  // Only real user input counts: a synthetic click dispatched by page
  // JavaScript (isTrusted === false) is ignored, so a malicious page
  // cannot trigger a download request (or dialog spam) on its own.
  if (!isTrustedUserClick(event)) return
  if (!currentVideo) return
  // Second click while unpaired opens the Options page to pair.
  if (needsPair) {
    showDefault()
    void chrome.runtime.openOptionsPage()
    return
  }
  const video = currentVideo
  setButtonState('Sending…', true)
  void resolveClickUrl(video).then((url) => {
    if (!url) {
      // Nothing resolved (SPA root with no permalink in the DOM and
      // no sniffed media): say so here instead of sending the app a
      // bare origin it can only reject.
      setButtonState('No link found', true)
      if (feedbackTimer !== undefined) clearTimeout(feedbackTimer)
      feedbackTimer = setTimeout(showDefault, FEEDBACK_MS)
      return
    }
    void chrome.runtime
      .sendMessage({ type: 'dovira-download', url, referer: location.href, direct: false })
      .then((response) => {
        const r = response as { ok?: boolean; error?: string; direct?: boolean } | undefined
        if (r?.ok) {
          // Dialog flow: the app opened the Add dialog — the download
          // starts when the user confirms there (r.direct is never true
          // for the floating button now).
          setButtonState(r?.direct ? 'Downloading' : 'Sent to DOVIRA', true)
        } else if (r?.error === 'unauthorized') {
          needsPair = true
          setButtonState('Pair DOVIRA', false)
          return // stays until clicked (opens Options) or the mouse moves on
        } else if (r?.error === 'app-not-running') {
          setButtonState('App not running', true)
        } else if (r?.error === 'no-video-link') {
          setButtonState('No link found', true)
        } else if (r?.error === 'duplicate') {
          // The file is already on disk (the app's duplicate guard said
          // so) — honest feedback, not a failure.
          setButtonState('Already downloaded', true)
        } else {
          setButtonState('Failed — try again', true)
        }
        if (feedbackTimer !== undefined) clearTimeout(feedbackTimer)
        feedbackTimer = setTimeout(showDefault, FEEDBACK_MS)
      })
      .catch(() => {
        setButtonState('Failed — try again', true)
        if (feedbackTimer !== undefined) clearTimeout(feedbackTimer)
        feedbackTimer = setTimeout(showDefault, FEEDBACK_MS)
      })
  })
}

/** Right/top offsets avoid measuring the button's width. */
function positionButton(video: HTMLVideoElement): void {
  if (!button) return
  const rect = video.getBoundingClientRect()
  const host = document.fullscreenElement
  if (host) {
    // Inside the fullscreen element, positioned absolutely against it.
    if (button.parentElement !== host) host.appendChild(button)
    const hostRect = host.getBoundingClientRect()
    button.style.position = 'absolute'
    button.style.top = `${Math.max(0, rect.top - hostRect.top + 8)}px`
    button.style.right = `${Math.max(0, hostRect.right - rect.right + 8)}px`
    button.style.left = 'auto'
    button.style.bottom = 'auto'
  } else {
    if (button.parentElement !== document.body) document.body.appendChild(button)
    button.style.position = 'fixed'
    button.style.top = `${Math.max(0, rect.top + 8)}px`
    button.style.right = `${Math.max(0, window.innerWidth - rect.right + 8)}px`
    button.style.left = 'auto'
    button.style.bottom = 'auto'
  }
}

function showFor(video: HTMLVideoElement): void {
  if (!isDownloadableVideo(video)) return
  if (hideTimer !== undefined) {
    clearTimeout(hideTimer)
    hideTimer = undefined
  }
  if (!button) button = createButton()
  currentVideo = video
  positionButton(video)
  button.style.display = 'flex'
}

function hideButton(): void {
  if (hideTimer !== undefined) {
    clearTimeout(hideTimer)
    hideTimer = undefined
  }
  currentVideo = null
  if (button) button.style.display = 'none'
}

function scheduleHide(): void {
  if (hideTimer !== undefined) return
  hideTimer = setTimeout(hideButton, HIDE_DELAY_MS)
}

function start(): void {
  // Delegated hover — covers videos added later by SPAs (YouTube,
  // Facebook) without a listener per video.
  document.addEventListener('mouseover', (e) => {
    const target = e.target as Element | null
    // Direct hit first (cheap, covers plain <video> pages)…
    let video = target?.closest?.('video') as HTMLVideoElement | null
    // …then look UNDER the cursor: Facebook Reels / YouTube's control
    // bar overlay the <video>, so e.target is the overlay, never the
    // video — the button never appeared there (2026-11-24). The first
    // video in the element stack at the cursor is the one hovered.
    if (!video) {
      for (const el of document.elementsFromPoint(e.clientX, e.clientY)) {
        if (el.tagName === 'VIDEO') {
          video = el as HTMLVideoElement
          break
        }
      }
    }
    if (video) showFor(video)
  })
  document.addEventListener('mouseout', (e) => {
    if (!currentVideo) return
    // Still over the current video (or one of its overlays, or the
    // button itself sitting on top of it)? Stay. Only hide once the
    // cursor has really left the video — the old handler hid whenever
    // the cursor left the <video> element itself, which never fired
    // while an overlay covered it, so the button could also stick.
    for (const el of document.elementsFromPoint(e.clientX, e.clientY)) {
      if (el === currentVideo || el.tagName === 'VIDEO') return
    }
    scheduleHide()
  })
  // Keep the button glued to the video while the page moves.
  const reposition = (): void => {
    if (currentVideo) positionButton(currentVideo)
  }
  window.addEventListener('scroll', reposition, true)
  window.addEventListener('resize', reposition)
  document.addEventListener('fullscreenchange', reposition)
  // The hovered video left the DOM (SPA navigation) — hide.
  const observer = new MutationObserver(() => {
    if (currentVideo && !currentVideo.isConnected) hideButton()
  })
  if (document.body) {
    observer.observe(document.body, { childList: true, subtree: true })
  } else {
    document.addEventListener('DOMContentLoaded', () => {
      observer.observe(document.body, { childList: true, subtree: true })
    })
  }
}

// The app owns the switch (Settings > Setup & diagnostics, ON by
// default) and syncs it here on every background ping. A missing key
// means "never synced yet" — treat it as ON, the app default. A page
// already open needs a reload to pick a change up.
void chrome.storage.local.get('floatingButton').then((items) => {
  if (items['floatingButton'] !== false) start()
})
