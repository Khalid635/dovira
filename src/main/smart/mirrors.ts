/**
 * v1.6 (Resilience) — GitHub / HuggingFace mirror race.
 *
 * GitHub release assets and HuggingFace files are slow or unreachable
 * from some networks; mirror proxies can be much faster. The race:
 * build candidate URLs (the original + user-configured mirror
 * templates), probe them in parallel with a short timeout, and hand
 * aria2 the winner first with the rest as fallback URIs.
 *
 * Honesty note: DOVIRA ships NO built-in third-party proxy list.
 * Public gh-proxy style mirrors come and go and route user traffic
 * through strangers' servers, so the candidate list is the original
 * URL plus whatever templates the user adds in Settings (empty by
 * default = original-only, i.e. today's behavior). The framework —
 * eligibility, candidate building, racing, validation, header
 * stripping — is what v1.6 delivers.
 *
 * Auth safety: when a non-original candidate is in play, Cookie and
 * Authorization headers are stripped before the download starts —
 * credentials for the origin must never leak to a mirror.
 */

export interface MirrorProbeResult {
  url: string
  ok: boolean
  /** HTTP status when the probe got one. */
  status: number | null
  /** Content-Length when known. */
  size: number | null
  /** Server advertised range support (Accept-Ranges: bytes or a 206). */
  ranges: boolean
  /** Probe round-trip in ms (lower wins ties). */
  ms: number
}

export interface MirrorRaceResult {
  /** Winning URL (first URI for aria2). */
  winner: string
  /** Remaining validated candidates, best first (aria2 fallback URIs). */
  fallbacks: string[]
  /** Every probe outcome, for logging/diagnostics. */
  results: MirrorProbeResult[]
  /** True when a non-original candidate won or is in the fallback list. */
  usedMirror: boolean
}

export type MirrorProbe = (url: string) => Promise<MirrorProbeResult>

/** URLs the race applies to: GitHub release/archive assets + HF resolve files. */
export function isMirrorEligible(url: string): boolean {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return false
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false
  const host = u.hostname.toLowerCase()
  if (host === 'github.com') {
    return /^\/[^/]+\/[^/]+\/(releases\/download|archive)\//.test(u.pathname)
  }
  if (host === 'objects.githubusercontent.com' || host === 'release-assets.githubusercontent.com') {
    return true
  }
  if (host === 'huggingface.co') {
    return u.pathname.includes('/resolve/')
  }
  // HF's file CDN: /resolve/ redirects land here, paths carry no marker.
  if (host === 'cdn-lfs.huggingface.co') return true
  return false
}

/**
 * Candidate URLs: the original first, then each valid template
 * applied. Templates carry {url} (raw) or {urlEncoded} (URI-encoded);
 * a template whose result is not an http(s) URL is skipped.
 */
export function buildMirrorCandidates(url: string, templates: string[]): string[] {
  const out = [url]
  const seen = new Set([url])
  for (const raw of templates) {
    const t = raw.trim()
    if (!t || (!t.includes('{url}') && !t.includes('{urlEncoded}'))) continue
    const candidate = t.replaceAll('{urlEncoded}', encodeURIComponent(url)).replaceAll('{url}', url)
    try {
      const u = new URL(candidate)
      if (u.protocol !== 'http:' && u.protocol !== 'https:') continue
    } catch {
      continue
    }
    if (seen.has(candidate)) continue
    seen.add(candidate)
    out.push(candidate)
    if (out.length >= 6) break // original + at most 5 mirrors (aria2 URI cap)
  }
  return out
}

/** Validate a Settings template the same way candidate building does. */
export function isValidMirrorTemplate(template: string): boolean {
  const t = template.trim()
  if (!t || t.length > 500) return false
  if (!t.includes('{url}') && !t.includes('{urlEncoded}')) return false
  const probe = t
    .replaceAll('{urlEncoded}', encodeURIComponent('https://example.com/f.zip'))
    .replaceAll('{url}', 'https://example.com/f.zip')
  try {
    const u = new URL(probe)
    return u.protocol === 'http:' || u.protocol === 'https:'
  } catch {
    return false
  }
}

/**
 * Race the candidates: probe all in parallel, keep the validated
 * ones (ok status; size > 0 when known), rank by range support then
 * speed. The original URL is always kept as the last fallback even
 * when its probe failed — aria2 may still manage where a HEAD probe
 * could not. With a single candidate the race is a no-op.
 */
export async function raceMirrors(
  candidates: string[],
  probe: MirrorProbe
): Promise<MirrorRaceResult> {
  const original = candidates[0]
  if (candidates.length <= 1) {
    return { winner: original, fallbacks: [], results: [], usedMirror: false }
  }
  const results = await Promise.all(
    candidates.map(async (url): Promise<MirrorProbeResult> => {
      try {
        return await probe(url)
      } catch {
        return {
          url,
          ok: false,
          status: null,
          size: null,
          ranges: false,
          ms: Number.MAX_SAFE_INTEGER
        }
      }
    })
  )
  const valid = results
    .filter((r) => r.ok && (r.size === null || r.size > 0))
    .sort((a, b) => Number(b.ranges) - Number(a.ranges) || a.ms - b.ms)
  if (valid.length === 0) {
    return { winner: original, fallbacks: [], results, usedMirror: false }
  }
  const winner = valid[0].url
  const fallbacks = valid.slice(1).map((r) => r.url)
  if (winner !== original && !fallbacks.includes(original)) fallbacks.push(original)
  return { winner, fallbacks, results, usedMirror: winner !== original || fallbacks.length > 0 }
}

/**
 * Drop credential headers when mirrors are in play. aria2 sends the
 * per-download `header` list to every URI, so origin cookies must be
 * removed before a mirror download starts.
 */
export function stripAuthHeaders(headers: string[]): string[] {
  return headers.filter((h) => !/^\s*(cookie|authorization)\s*:/i.test(h))
}

/**
 * Default probe: HEAD with a ranged-GET fallback for servers that
 * refuse HEAD. 5s budget per candidate.
 */
export function makeMirrorProbe(timeoutMs = 5_000): MirrorProbe {
  return async (url: string): Promise<MirrorProbeResult> => {
    const started = Date.now()
    const done = (partial: Partial<MirrorProbeResult>): MirrorProbeResult => ({
      url,
      ok: false,
      status: null,
      size: null,
      ranges: false,
      ...partial,
      ms: Date.now() - started
    })
    try {
      const head = await fetch(url, {
        method: 'HEAD',
        redirect: 'follow',
        signal: AbortSignal.timeout(timeoutMs)
      })
      const len = Number(head.headers.get('content-length') ?? 0)
      const ranges = (head.headers.get('accept-ranges') ?? '').toLowerCase().includes('bytes')
      if (head.ok) {
        return done({
          ok: true,
          status: head.status,
          size: Number.isFinite(len) && len > 0 ? len : null,
          ranges
        })
      }
      if (head.status !== 405 && head.status !== 501) {
        return done({ ok: false, status: head.status })
      }
    } catch {
      return done({})
    }
    // HEAD refused — a 1-byte ranged GET proves reachability + ranges.
    try {
      const res = await fetch(url, {
        method: 'GET',
        headers: { Range: 'bytes=0-0' },
        redirect: 'follow',
        signal: AbortSignal.timeout(timeoutMs)
      })
      const cr = res.headers.get('content-range') ?? ''
      const total = Number(cr.split('/')[1] ?? 0)
      try {
        await res.body?.cancel()
      } catch {
        // Body cancel is best-effort.
      }
      return done({
        ok: res.status === 200 || res.status === 206,
        status: res.status,
        size: Number.isFinite(total) && total > 0 ? total : null,
        ranges: res.status === 206
      })
    } catch {
      return done({})
    }
  }
}
