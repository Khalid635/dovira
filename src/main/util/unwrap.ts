/**
 * v1.6 (Resilience) — wrapped-link unwrap.
 *
 * Links people paste are often wrappers around the real URL:
 *   - redirect wrappers with the target in a query param
 *     (google.com/url?q=, l.facebook.com/l.php?u=, Outlook SafeLinks,
 *     youtube.com/redirect?q=, duckduckgo uddg=, ...);
 *   - base64-wrapped schemes from the thunder/flashget/qqdl family;
 *   - shorteners (t.co, bit.ly, ...) that only resolve over HTTP.
 *
 * unwrapWrappedUrl is the pure, synchronous half (params + base64).
 * unwrapUrl adds shortener resolution through an injected fetch-like
 * function, following redirects manually so nothing is downloaded.
 * Only known shortener hosts trigger a network call — a normal link
 * never costs a request. Wrappers nest (a SafeLink around a t.co
 * around the target), so unwrapping loops up to 3 levels.
 */

export interface UnwrapResult {
  /** The URL to actually use. */
  url: string
  /** True when unwrapping changed the URL. */
  unwrapped: boolean
  /** How the wrapper was recognized ('google', 'facebook', 'thunder', 'shortener', ...). */
  via?: string
}

/** host → query params that carry the real target, in preference order. */
const PARAM_WRAPPERS: { hosts: (h: string) => boolean; params: string[]; via: string }[] = [
  {
    hosts: (h) => h === 'l.facebook.com' || h === 'lm.facebook.com' || h === 'l.instagram.com',
    params: ['u'],
    via: 'facebook'
  },
  {
    hosts: (h) => h.endsWith('.safelinks.protection.outlook.com'),
    params: ['url'],
    via: 'safelinks'
  },
  {
    hosts: (h) => /(^|\.)google\.[a-z.]+$/.test(h),
    params: ['q', 'url'],
    via: 'google'
  },
  {
    hosts: (h) => h === 'www.youtube.com' || h === 'youtube.com' || h === 'm.youtube.com',
    params: ['q'],
    via: 'youtube-redirect'
  },
  {
    hosts: (h) => h === 'duckduckgo.com' || h === 'html.duckduckgo.com',
    params: ['uddg'],
    via: 'duckduckgo'
  },
  {
    hosts: (h) => h === 'vk.com' || h === 'vk.ru',
    params: ['to'],
    via: 'vk'
  },
  {
    hosts: (h) => h === 'steamcommunity.com',
    params: ['u'],
    via: 'steam'
  },
  {
    hosts: (h) => h === 'href.li',
    params: [''],
    via: 'href.li'
  }
]

/** Hosts whose links only resolve by following an HTTP redirect. */
const SHORTENER_HOSTS = new Set([
  't.co',
  'bit.ly',
  'tinyurl.com',
  'rb.gy',
  'shorturl.at',
  'is.gd',
  'v.gd',
  'ow.ly',
  'buff.ly',
  'rebrand.ly',
  'cutt.ly',
  's.id',
  'lnkd.in',
  't.ly',
  'short.io',
  'bl.ink',
  'yourls.org'
])

function asHttpUrl(s: string): string | null {
  try {
    const u = new URL(s)
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : null
  } catch {
    return null
  }
}

function decodeBase64Loose(s: string): string | null {
  try {
    const cleaned = s.replace(/\s+/g, '')
    if (!/^[A-Za-z0-9+/=_-]+$/.test(cleaned)) return null
    const text = Buffer.from(cleaned, 'base64').toString('utf-8')
    return text.includes('://') ? text : null
  } catch {
    return null
  }
}

/** thunder://, flashget://, qqdl:// — base64 payloads with marker wraps. */
function unwrapScheme(url: string): UnwrapResult | null {
  const m = url.match(/^(thunder|flashget|qqdl):\/\/(.+)$/i)
  if (!m) return null
  const scheme = m[1].toLowerCase()
  const decoded = decodeBase64Loose(m[2])
  if (!decoded) return null
  let inner = decoded
  if (scheme === 'thunder') inner = inner.replace(/^AA/, '').replace(/ZZ$/, '')
  if (scheme === 'flashget')
    inner = inner.replace(/^\[FLASHGET\]/i, '').replace(/\[FLASHGET\]$/i, '')
  const http = asHttpUrl(inner.trim())
  return http ? { url: http, unwrapped: true, via: scheme } : null
}

/** One pure unwrap step (params / base64). Null when not a known wrapper. */
function unwrapOnce(url: string): UnwrapResult | null {
  const scheme = unwrapScheme(url)
  if (scheme) return scheme
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  const host = parsed.hostname.toLowerCase()
  // youtube redirect lives on /redirect only — a watch URL's q param
  // is a search term, never a wrapper.
  if (
    (host === 'www.youtube.com' || host === 'youtube.com' || host === 'm.youtube.com') &&
    parsed.pathname !== '/redirect'
  ) {
    return null
  }
  if (host === 'href.li') {
    // href.li/?https://target — the whole query is the target.
    const raw = parsed.search.replace(/^\?/, '')
    const http = asHttpUrl(decodeURIComponent(raw))
    return http ? { url: http, unwrapped: true, via: 'href.li' } : null
  }
  for (const w of PARAM_WRAPPERS) {
    if (!w.hosts(host)) continue
    for (const p of w.params) {
      if (!p) continue
      const v = parsed.searchParams.get(p)
      if (!v) continue
      const http = asHttpUrl(v)
      if (http && http !== url) return { url: http, unwrapped: true, via: w.via }
    }
    return null
  }
  return null
}

/**
 * Pure unwrap: param wrappers + base64 schemes, up to 3 nested levels.
 * Returns the input unchanged (unwrapped=false) for ordinary links.
 */
export function unwrapWrappedUrl(url: string): UnwrapResult {
  let current = url.trim()
  let via: string | undefined
  for (let i = 0; i < 3; i++) {
    const step = unwrapOnce(current)
    if (!step) break
    current = step.url
    via = step.via
  }
  return { url: current, unwrapped: current !== url.trim(), via }
}

export function isShortenerUrl(url: string): boolean {
  try {
    return SHORTENER_HOSTS.has(new URL(url).hostname.toLowerCase())
  } catch {
    return false
  }
}

export type RedirectFetch = (
  url: string,
  init: { method: string; redirect: 'manual'; signal?: AbortSignal }
) => Promise<{ status: number; headers: { get(name: string): string | null } }>

/**
 * Follow a shortener's redirects manually (HEAD, up to 5 hops).
 * Returns the final URL, or the input when resolution fails — a
 * shortener that won't resolve is left for the engines to try.
 */
export async function resolveShortUrl(
  url: string,
  fetchFn: RedirectFetch,
  timeoutMs = 8_000
): Promise<string> {
  let current = url
  for (let hop = 0; hop < 5; hop++) {
    let res: Awaited<ReturnType<RedirectFetch>>
    try {
      res = await fetchFn(current, {
        method: 'HEAD',
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs)
      })
    } catch {
      return current
    }
    if (res.status < 300 || res.status >= 400) return current
    const loc = res.headers.get('location')
    if (!loc) return current
    const next = asHttpUrl(new URL(loc, current).toString())
    if (!next || next === current) return current
    current = next
  }
  return current
}

/**
 * Full unwrap: pure wrappers first, then shortener resolution, then
 * pure wrappers again (a shortener may land on a wrapper). Network
 * calls happen only for known shortener hosts.
 */
export async function unwrapUrl(url: string, fetchFn?: RedirectFetch): Promise<UnwrapResult> {
  const first = unwrapWrappedUrl(url)
  let current = first.url
  let via = first.via
  if (fetchFn && isShortenerUrl(current)) {
    const resolved = await resolveShortUrl(current, fetchFn)
    if (resolved !== current) {
      current = resolved
      via = via ?? 'shortener'
    }
  }
  const second = unwrapWrappedUrl(current)
  if (second.unwrapped) {
    current = second.url
    via = via ?? second.via
  }
  return { url: current, unwrapped: current !== url.trim(), via }
}
