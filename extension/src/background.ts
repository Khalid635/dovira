/**
 * DOVIRA extension — background service worker (Manifest V3).
 *
 * chrome.* types come from ./chrome.d.ts (included via tsconfig).
 *
 * Self-contained BY DESIGN: MV3 service workers cannot reliably import
 * ES modules across Chrome and Firefox, so this file carries its own
 * small copies of the helpers in lib.ts (formatNetscapeCookies,
 * isSupportedUrl). lib.ts is the source of truth — keep them in sync.
 *
 * Architecture: the background worker is the ONLY part that talks to
 * the app's Local API (http://127.0.0.1:<port>). The content script
 * and popup never fetch the API directly — a content script's Origin
 * would be the page's origin, and the API rejects web-page origins.
 *
 * v1.2.0: the worker also pings the app every minute (chrome.alarms),
 * so the app can show a live "extension connected" status, and syncs
 * the floating-button / intercept switches FROM the app — the app is
 * the single source of truth for them (Settings > Setup & diagnostics).
 */

const DEFAULT_PORT = 17530

interface ExtSettings {
  token: string
  port: number
  interceptDownloads: boolean
}

async function loadSettings(): Promise<ExtSettings> {
  const items = await chrome.storage.local.get(['token', 'port', 'interceptDownloads'])
  return {
    token: typeof items['token'] === 'string' ? (items['token'] as string) : '',
    port: typeof items['port'] === 'number' ? (items['port'] as number) : DEFAULT_PORT,
    interceptDownloads: items['interceptDownloads'] === true
  }
}

function isSupportedUrl(url: string): boolean {
  if (typeof url !== 'string' || url.length === 0 || url.length > 4096) return false
  try {
    const u = new URL(url)
    return u.protocol === 'http:' || u.protocol === 'https:' || u.protocol === 'magnet:'
  } catch {
    return false
  }
}

/** chrome.cookies.Cookie[] → Netscape cookies.txt text (yt-dlp's --cookies format). */
/**
 * Bare origin (scheme + host, no path/query) — a site's homepage,
 * never a video link. Copy of lib.ts isBareOriginUrl (renamed here:
 * background and content compile as classic scripts in one program,
 * so the copies must not share a global name).
 */
function isBareOrigin(url: string): boolean {
  try {
    const u = new URL(url)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false
    return (u.pathname === '' || u.pathname === '/') && u.search === ''
  } catch {
    return false
  }
}

/**
 * Best sniffed media URL for the takeover fallback: adaptive
 * manifests first, then plain video files, most recently seen within
 * each rank. Copy of lib.ts (source of truth there).
 */
function pickSniffedMediaUrl(resources: SniffedResource[]): string | null {
  const rank = (k: string): number => (k === 'hls' || k === 'dash' ? 0 : k === 'video' ? 1 : 2)
  const usable = resources.filter((r) => rank(r.kind) < 2 && isSupportedUrl(r.url))
  usable.sort((a, b) => rank(a.kind) - rank(b.kind) || (b.lastSeenAt ?? 0) - (a.lastSeenAt ?? 0))
  return usable[0]?.url ?? null
}

function formatNetscapeCookies(cookies: ChromeCookie[]): string {
  const lines = ['# Netscape HTTP Cookie File', '# DOVIRA extension — per-link cookies']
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

async function notify(title: string, message: string): Promise<void> {
  try {
    await chrome.notifications.create({
      type: 'basic',
      iconUrl: 'icons/icon.png',
      title,
      message
    })
  } catch {
    // Notifications are best-effort — a failed toast must not lose the download.
  }
}

/**
 * v1.2.0: one ping against the app's /status. Shared by the periodic
 * alarm, startup, install, and the popup/options "Test connection".
 * Next-level: the ping also reports this extension's Options page URL
 * (X-Dovira-Options-Url) so the app's one-click "Pair extension"
 * button knows exactly which chrome-extension:// (or moz-extension://)
 * page to open with the token.
 */
async function pingApp(): Promise<{ ok: boolean; error?: string }> {
  const settings = await loadSettings()
  if (!settings.token) return { ok: false, error: 'unauthorized' }
  try {
    const res = await fetch(`http://127.0.0.1:${settings.port}/status`, {
      headers: {
        Authorization: `Bearer ${settings.token}`,
        'X-Dovira-Options-Url': chrome.runtime.getURL('options.html')
      }
    })
    return {
      ok: res.ok,
      error: res.ok ? undefined : res.status === 401 ? 'unauthorized' : 'failed'
    }
  } catch {
    return { ok: false, error: 'app-not-running' }
  }
}

/**
 * v1.2.0: pull the floating-button / intercept switches from the app
 * (GET /extension-settings, token-authenticated). The options page no
 * longer owns them. A failed fetch keeps the cached values.
 */
async function syncExtensionSettings(): Promise<void> {
  const settings = await loadSettings()
  if (!settings.token) return
  try {
    const res = await fetch(`http://127.0.0.1:${settings.port}/extension-settings`, {
      headers: { Authorization: `Bearer ${settings.token}` }
    })
    if (!res.ok) return
    const data = (await res.json()) as {
      ok?: boolean
      floatingButton?: boolean
      interceptDownloads?: boolean
      language?: string
    }
    if (!data.ok) return
    await chrome.storage.local.set({
      floatingButton: data.floatingButton === true,
      interceptDownloads: data.interceptDownloads === true,
      // The popup and options pages follow the app's UI language while a
      // synced value exists; i18n.ts falls back to the browser language.
      language: data.language === 'bn' ? 'bn' : data.language === 'en' ? 'en' : undefined
    })
  } catch {
    // App not running — keep the cached values.
  }
}

async function pingAndSync(): Promise<void> {
  const r = await pingApp()
  if (r.ok) await syncExtensionSettings()
}

type SendError = 'app-not-running' | 'unauthorized' | 'failed' | string

interface SendResult {
  ok: boolean
  error?: SendError
  /** True when the app started the download at once (direct flow). */
  direct?: boolean
}

/**
 * Send one URL to the DOVIRA app. Cookies for that URL travel with it
 * (Netscape format, per link only), plus the browser's User-Agent and
 * the page URL as Referer. Cookies are never logged anywhere.
 *
 * `direct` starts the download at once with the auto quality/
 * subtitle pick — no Add dialog. No extension sender uses it now:
 * the floating button opens the Add dialog since 2026-11-24 (so the
 * user picks Video quality or Audio before the download starts);
 * the flag stays for API senders, and the app's direct path is kept
 * for the AI Assistant's download command.
 */
async function sendToApp(url: string, referer?: string, direct = false): Promise<SendResult> {
  const settings = await loadSettings()
  if (!settings.token) {
    await notify(
      'DOVIRA — not paired',
      'Open the DOVIRA extension options and paste the pairing token from the app (Settings > Browser & Cookies).'
    )
    return { ok: false, error: 'unauthorized' }
  }
  let cookiesText = ''
  try {
    const cookies = await chrome.cookies.getAll({ url })
    if (cookies.length > 0) cookiesText = formatNetscapeCookies(cookies)
  } catch {
    // No cookies readable for this URL — send without them.
  }
  let res: Response
  try {
    res = await fetch(`http://127.0.0.1:${settings.port}/downloads`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${settings.token}`
      },
      body: JSON.stringify({
        url,
        cookies: cookiesText || undefined,
        userAgent: navigator.userAgent,
        referer: referer || undefined,
        direct: direct || undefined
      })
    })
  } catch {
    await notify('DOVIRA app is not running', 'Start the DOVIRA desktop app and try again.')
    return { ok: false, error: 'app-not-running' }
  }
  if (res.status === 401) {
    await notify(
      'DOVIRA — pairing failed',
      'The token is wrong. Copy the current token from the app (Settings > Browser & Cookies) into the extension options.'
    )
    return { ok: false, error: 'unauthorized' }
  }
  let data: {
    ok?: boolean
    error?: string
    direct?: boolean
    dialog?: boolean
    id?: string
  } = {}
  try {
    data = (await res.json()) as {
      ok?: boolean
      error?: string
      direct?: boolean
      dialog?: boolean
      id?: string
    }
  } catch {
    // Non-JSON response — treated as a failure below.
  }
  if (!res.ok || !data.ok) {
    const message =
      data.error === 'playlist'
        ? 'That is a playlist link — open it in the DOVIRA app to pick videos.'
        : 'Could not add the download. Check the app and try again.'
    await notify('DOVIRA — download failed', message)
    return { ok: false, error: data.error ?? 'failed' }
  }
  return { ok: true, direct: data.direct === true }
}

// Right-click menu: link + video/page. Created once on install.
// (Guarded: some Chromium embedders lack contextMenus/downloads —
// an unguarded top-level access would kill the whole worker.)
chrome.runtime.onInstalled.addListener(() => {
  const menus = chrome.contextMenus
  if (menus) {
    menus.removeAll(() => {
      menus.create({
        id: 'dovira-download-link',
        title: 'Download with DOVIRA',
        contexts: ['link']
      })
      menus.create({
        id: 'dovira-download-page',
        title: 'Download this page with DOVIRA',
        contexts: ['page', 'video']
      })
    })
  }
  // v1.2.0: check in with the app every minute (status + behaviour sync).
  chrome.alarms.create('dovira-sync', { periodInMinutes: 1 })
  void pingAndSync()
})

chrome.runtime.onStartup.addListener(() => {
  void pingAndSync()
})

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name !== 'dovira-sync') return
  void pingAndSync()
})

chrome.contextMenus?.onClicked.addListener((info) => {
  const url = info.linkUrl ?? info.srcUrl ?? info.pageUrl
  if (!url || !isSupportedUrl(url)) return
  void (async () => {
    const result = await sendToApp(url, info.pageUrl)
    if (result.ok) await notify('Sent to DOVIRA', 'The download was added to the app queue.')
  })()
})

// Messages from the content script (floating button) and the popup.
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  const msg = message as { type?: string; url?: string; referer?: string; direct?: boolean }
  if (msg.type === 'dovira-resolve-sniffed') {
    // Takeover fallback: the content script could not resolve a media
    // page URL from the DOM (SPA root, no permalink), so hand back the
    // best media/manifest URL sniffed for the sender's tab.
    const tabId = (_sender as { tab?: { id?: number } }).tab?.id
    void (async () => {
      try {
        const resources = typeof tabId === 'number' ? await loadSniffed(tabId) : []
        const url = pickSniffedMediaUrl(resources)
        sendResponse(url ? { ok: true, url } : { ok: false })
      } catch {
        sendResponse({ ok: false })
      }
    })()
    return true // async response
  }
  if (
    msg.type === 'dovira-download' &&
    typeof msg.url === 'string' &&
    isSupportedUrl(msg.url) &&
    isBareOrigin(msg.url)
  ) {
    // Belt and braces: a bare origin can only fail in the app
    // ("Unsupported URL") — answer with the no-link state instead.
    sendResponse({ ok: false, error: 'no-video-link' })
    return
  }
  if (msg.type === 'dovira-download' && typeof msg.url === 'string' && isSupportedUrl(msg.url)) {
    // Every sender uses the dialog flow now — the floating button
    // used to send direct: true (removed 2026-11-24: no quality /
    // audio choice that way). The `direct` flag is still passed
    // through for any sender that sets it.
    // Fix 2(b): the sender's button sits on "Sending…" until this replies,
    // so a rejection anywhere inside sendToApp (e.g. storage failing)
    // must still answer — a lost reply is the forever-hang. The 401 case
    // itself already answers { ok:false, error:'unauthorized' } (the
    // floating button then shows "Pair DOVIRA"); this catch is the
    // backstop for every other failure.
    void sendToApp(msg.url, msg.referer, msg.direct === true)
      .then((r) => sendResponse(r))
      .catch(() => sendResponse({ ok: false, error: 'failed' }))
    return true // async response
  }
  if (msg.type === 'dovira-get-resources') {
    const tabId = (msg as { tabId?: unknown }).tabId
    void (async () => {
      try {
        const resources = typeof tabId === 'number' ? await loadSniffed(tabId) : []
        sendResponse({ ok: true, resources, sniffingEnabled })
      } catch {
        sendResponse({ ok: false, resources: [], sniffingEnabled })
      }
    })()
    return true // async response
  }
  if (msg.type === 'dovira-download-resources') {
    const m = msg as { urls?: unknown; referer?: unknown }
    const urls = Array.isArray(m.urls)
      ? m.urls.filter((u): u is string => typeof u === 'string' && isSupportedUrl(u))
      : []
    void (async () => {
      let sent = 0
      let failed = 0
      for (const url of urls.slice(0, 20)) {
        const r = await sendToApp(url, typeof m.referer === 'string' ? m.referer : undefined)
        if (r.ok) sent++
        else failed++
      }
      sendResponse({ ok: failed === 0, sent, failed })
    })()
    return true // async response
  }
  if (msg.type === 'dovira-clear-resources') {
    const tabId = (msg as { tabId?: unknown }).tabId
    void (async () => {
      if (typeof tabId === 'number') await clearSniffed(tabId)
      sendResponse({ ok: true })
    })()
    return true // async response
  }
  if (msg.type === 'dovira-ping') {
    // Fix 2(b): same never-lose-the-reply rule as above — the popup /
    // options page waits on this response to clear its status.
    void (async () => {
      try {
        const r = await pingApp()
        if (r.ok) await syncExtensionSettings()
        sendResponse(r)
      } catch {
        sendResponse({ ok: false, error: 'failed' })
      }
    })()
    return true // async response
  }
  return false
})

// Optional intercept (OFF by default — see options): cancel the browser's
// own download and send the URL to the app instead.
chrome.downloads?.onCreated.addListener((item) => {
  void (async () => {
    const settings = await loadSettings()
    if (!settings.interceptDownloads) return
    if (!isSupportedUrl(item.url)) return
    chrome.downloads?.cancel(item.id, () => {
      // Callback form: works in Chrome and Firefox alike; a failure
      // (already finished) just means there is nothing to cancel.
      void chrome.runtime.lastError
    })
    const result = await sendToApp(item.url)
    if (result.ok) {
      await notify('Sent to DOVIRA', 'The browser download was moved to the app.')
    }
  })()
})

// --- v1.7: media sniffing -------------------------------------------
// Observe media responses per tab (webRequest, non-blocking) so the
// popup can list downloadable video/audio/HLS/DASH/images. Local-only:
// the list lives in memory + session storage, nothing is sent
// anywhere except a download the user explicitly sends to DOVIRA.
// classifyResource below is a minimal copy of lib.ts (self-contained
// worker); lib.ts is the source of truth — keep them in sync.

type SniffKind = 'video' | 'audio' | 'hls' | 'dash' | 'image' | 'subtitle' | 'segment'

interface SniffedResource {
  url: string
  kind: SniffKind
  contentType: string | null
  size: number | null
  firstSeenAt: number
  lastSeenAt: number
}

const MAX_SNIFFED_PER_TAB = 100
const sniffedByTab = new Map<number, SniffedResource[]>()
let sniffingEnabled = true

const SNIFF_VIDEO = new Set([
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
const SNIFF_AUDIO = new Set(['mp3', 'm4a', 'aac', 'ogg', 'opus', 'wav', 'flac'])
const SNIFF_IMAGE = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'avif', 'svg', 'bmp'])
const SNIFF_SUB = new Set(['vtt', 'srt', 'ass', 'ttml'])
const SNIFF_SEG = new Set(['ts', 'm4s', 'cmfv', 'cmfa', 'm2ts'])
const SNIFF_SEG_NAME = /(seg|segment|chunk|frag|fragment|part)[-_.]?\d+/i

function classifyResource(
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
  const segName = u.pathname.split('/').pop() ?? ''
  const dot = segName.lastIndexOf('.')
  const ext = dot > 0 ? segName.slice(dot + 1).toLowerCase() : ''
  const ct = (contentType ?? '').toLowerCase()
  // Manifests/subtitles are tiny by nature — no noise floor for them.
  if (ext === 'm3u8' || ct.includes('mpegurl')) return 'hls'
  if (ext === 'mpd' || ct.includes('dash+xml')) return 'dash'
  if (SNIFF_SUB.has(ext) || ct.includes('text/vtt')) return 'subtitle'
  if (size !== null && size < 2048) return null
  if (SNIFF_SEG.has(ext) || ct.includes('video/mp2t')) return 'segment'
  if (SNIFF_VIDEO.has(ext) || SNIFF_AUDIO.has(ext)) {
    if (SNIFF_SEG_NAME.test(segName)) return 'segment'
    return SNIFF_VIDEO.has(ext) ? 'video' : 'audio'
  }
  if (SNIFF_IMAGE.has(ext) || ct.startsWith('image/')) return 'image'
  if (ct.startsWith('video/')) return 'video'
  if (ct.startsWith('audio/')) return 'audio'
  return null
}

function sniffSessionKey(tabId: number): string {
  return `sniff:${tabId}`
}

async function loadSniffed(tabId: number): Promise<SniffedResource[]> {
  const cached = sniffedByTab.get(tabId)
  if (cached) return cached
  let list: SniffedResource[] = []
  try {
    const items = await chrome.storage.session.get(sniffSessionKey(tabId))
    const raw = items[sniffSessionKey(tabId)]
    if (Array.isArray(raw)) list = raw as SniffedResource[]
  } catch {
    // Session storage unavailable (older Firefox) — memory only.
  }
  sniffedByTab.set(tabId, list)
  return list
}

async function saveSniffed(tabId: number, list: SniffedResource[]): Promise<void> {
  sniffedByTab.set(tabId, list)
  try {
    await chrome.storage.session.set({ [sniffSessionKey(tabId)]: list })
  } catch {
    // Memory copy still serves this worker's lifetime.
  }
  const count = list.filter((r) => r.kind !== 'segment' && r.kind !== 'image').length
  try {
    await chrome.action.setBadgeText({ tabId, text: count > 0 ? String(count) : '' })
    if (count > 0) await chrome.action.setBadgeBackgroundColor({ tabId, color: '#22c55e' })
  } catch {
    // Tab may already be gone.
  }
}

async function clearSniffed(tabId: number): Promise<void> {
  sniffedByTab.delete(tabId)
  try {
    await chrome.storage.session.remove(sniffSessionKey(tabId))
  } catch {
    // Best-effort.
  }
  try {
    await chrome.action.setBadgeText({ tabId, text: '' })
  } catch {
    // Tab gone — nothing to clear.
  }
}

function headerValue(headers: ChromeResponseHeader[] | undefined, name: string): string | null {
  if (!headers) return null
  const h = headers.find((x) => x.name.toLowerCase() === name)
  return h?.value ?? null
}

function responseSize(headers: ChromeResponseHeader[] | undefined): number | null {
  const range = headerValue(headers, 'content-range')
  const total = range ? /\/(\d+)\s*$/.exec(range) : null
  if (total) return Number(total[1])
  const len = headerValue(headers, 'content-length')
  const n = len ? Number(len) : NaN
  return Number.isFinite(n) && n >= 0 ? n : null
}

async function refreshSniffingFlag(): Promise<void> {
  try {
    const items = await chrome.storage.local.get(['sniffingEnabled'])
    sniffingEnabled = items['sniffingEnabled'] !== false
  } catch {
    sniffingEnabled = true
  }
}

void refreshSniffingFlag()

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return
  const change = changes['sniffingEnabled']
  if (!change) return
  sniffingEnabled = change.newValue !== false
  if (!sniffingEnabled) {
    // Turning sniffing off drops what was collected — off means off.
    for (const tabId of [...sniffedByTab.keys()]) void clearSniffed(tabId)
  }
})

chrome.webRequest.onHeadersReceived.addListener(
  (details) => {
    if (!sniffingEnabled) return
    if (details.tabId < 0 || details.method !== 'GET') return
    if (details.statusCode !== 200 && details.statusCode !== 206) return
    if (details.type === 'main_frame') {
      // A fresh page load starts a fresh list.
      void clearSniffed(details.tabId)
      return
    }
    const contentType = headerValue(details.responseHeaders, 'content-type')
    const size = responseSize(details.responseHeaders)
    const kind = classifyResource(details.url, contentType, size)
    if (!kind) return
    void (async () => {
      const now = Date.now()
      const list = await loadSniffed(details.tabId)
      const existing = list.find((r) => r.url === details.url)
      if (existing) {
        existing.lastSeenAt = now
        if (existing.size === null) existing.size = size
        await saveSniffed(details.tabId, list)
        return
      }
      const next: SniffedResource = {
        url: details.url,
        kind,
        contentType,
        size,
        firstSeenAt: now,
        lastSeenAt: now
      }
      const out = [...list, next]
      if (out.length > MAX_SNIFFED_PER_TAB) {
        const rank = (k: SniffKind): number =>
          k === 'hls' || k === 'dash' ? 0 : k === 'segment' ? 3 : k === 'image' ? 2 : 1
        out.sort((a, b) => rank(a.kind) - rank(b.kind) || a.firstSeenAt - b.firstSeenAt)
        out.splice(MAX_SNIFFED_PER_TAB)
        out.sort((a, b) => a.firstSeenAt - b.firstSeenAt)
      }
      await saveSniffed(details.tabId, out)
    })()
  },
  { urls: ['<all_urls>'] },
  ['responseHeaders']
)

// SPA navigations do not fire main_frame webRequest — a URL change
// on the tab clears the list too.
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (typeof changeInfo.url === 'string') void clearSniffed(tabId)
})

chrome.tabs.onRemoved.addListener((tabId) => {
  void clearSniffed(tabId)
})
