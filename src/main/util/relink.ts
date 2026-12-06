/**
 * v1.6 (Resilience) — relink: replace a dead download link without
 * losing progress.
 *
 * A failed/stalled plain-file download often just needs a fresh URL
 * (expired signed link, moved file). Relink probes the new URL and
 * judges whether it plausibly serves the SAME file:
 *   - sizes known on both sides: equal → match, different → mismatch;
 *   - size unknown: filename + extension agreement decides how much
 *     to trust it ('unknown' still resumes — aria2's control file
 *     protects the partial, and a size surprise surfaces as an error
 *     the taxonomy explains);
 *   - a mismatch never silently resumes: the user chooses restart
 *     (partials deleted) or cancel.
 *
 * The verdict logic is pure; the probe takes an injected fetch.
 */
import { filenameFromUrl } from './filename.ts'

export type RelinkVerdict = 'match' | 'unknown' | 'mismatch'

export interface RelinkProbe {
  ok: boolean
  status: number | null
  /** Final URL after redirects. */
  finalUrl: string
  size: number | null
  filename: string | null
  acceptRanges: boolean
}

export interface RelinkAssessment {
  verdict: RelinkVerdict
  /** Human-readable reasons (English; the UI shows sizes, not these). */
  reasons: string[]
  probedSize: number | null
  currentSize: number | null
}

function extOf(name: string | null): string {
  if (!name) return ''
  const m = name.toLowerCase().match(/\.([a-z0-9]{1,10})$/)
  return m ? m[1] : ''
}

function stemOf(name: string | null): string {
  if (!name) return ''
  return name
    .toLowerCase()
    .replace(/\.[a-z0-9]{1,10}$/, '')
    .replace(/[^a-z0-9]+/g, '')
}

/**
 * Judge a probed replacement link against the download it would
 * resume. Sizes are the strongest signal; names break ties.
 */
export function assessRelink(input: {
  probedSize: number | null
  probedName: string | null
  acceptRanges: boolean
  currentSize: number | null
  currentName: string | null
  doneBytes: number
}): RelinkAssessment {
  const reasons: string[] = []
  const { probedSize, currentSize } = input
  const base = { probedSize, currentSize }

  if (probedSize !== null && probedSize > 0 && currentSize !== null && currentSize > 0) {
    if (probedSize === currentSize) {
      // Same file, but a partial cannot resume against a server
      // without range support — that is a restart decision.
      if (input.doneBytes > 0 && !input.acceptRanges) {
        reasons.push('sizes match but the server does not support resume (no ranges)')
        return { verdict: 'mismatch', reasons, ...base }
      }
      reasons.push('sizes match exactly')
      return { verdict: 'match', reasons, ...base }
    }
    reasons.push(`size differs (new ${probedSize} vs current ${currentSize})`)
    return { verdict: 'mismatch', reasons, ...base }
  }

  const nameEq =
    input.probedName !== null &&
    input.currentName !== null &&
    stemOf(input.probedName) !== '' &&
    stemOf(input.probedName) === stemOf(input.currentName)
  const extEq =
    extOf(input.probedName) !== '' && extOf(input.probedName) === extOf(input.currentName)

  if (input.probedName && input.currentName && !extEq) {
    reasons.push('file extension differs')
    return { verdict: 'mismatch', reasons, ...base }
  }
  if (nameEq) {
    reasons.push('filename matches; size unverified')
    return { verdict: 'unknown', reasons, ...base }
  }
  if (input.doneBytes > 0 && !input.acceptRanges) {
    // Resuming a partial against a server without ranges restarts the
    // file anyway — that is a restart decision, not a silent resume.
    reasons.push('server does not support resume (no ranges)')
    return { verdict: 'mismatch', reasons, ...base }
  }
  reasons.push('size unverified; names differ')
  return { verdict: 'unknown', reasons, ...base }
}

export type RelinkFetch = (
  url: string,
  init: { method: string; headers?: Record<string, string>; signal?: AbortSignal }
) => Promise<{
  ok: boolean
  status: number
  url?: string
  headers: { get(name: string): string | null }
  body?: { cancel(): Promise<void> } | null
}>

/**
 * Probe a replacement link: HEAD first, ranged-GET fallback for
 * HEAD-refusing servers (and to learn the total size + range support
 * when HEAD omits them).
 */
export async function probeRelinkTarget(
  url: string,
  fetchFn: RelinkFetch,
  timeoutMs = 10_000
): Promise<RelinkProbe> {
  const fail: RelinkProbe = {
    ok: false,
    status: null,
    finalUrl: url,
    size: null,
    filename: null,
    acceptRanges: false
  }
  try {
    const head = await fetchFn(url, { method: 'HEAD', signal: AbortSignal.timeout(timeoutMs) })
    const len = Number(head.headers.get('content-length') ?? 0)
    const ranges = (head.headers.get('accept-ranges') ?? '').toLowerCase().includes('bytes')
    const filename = filenameFromUrl(url, head.headers.get('content-disposition'))
    if (head.ok && Number.isFinite(len) && len > 0) {
      return {
        ok: true,
        status: head.status,
        finalUrl: head.url ?? url,
        size: len,
        filename,
        acceptRanges: ranges
      }
    }
    if (!head.ok && head.status !== 405 && head.status !== 501) {
      return { ...fail, status: head.status, finalUrl: head.url ?? url, filename }
    }
    // HEAD gave no size (or was refused): one ranged byte settles it.
    const res = await fetchFn(url, {
      method: 'GET',
      headers: { Range: 'bytes=0-0' },
      signal: AbortSignal.timeout(timeoutMs)
    })
    const cr = res.headers.get('content-range') ?? ''
    const total = Number(cr.split('/')[1] ?? 0)
    const resLen = Number(res.headers.get('content-length') ?? 0)
    try {
      await res.body?.cancel()
    } catch {
      // Best-effort.
    }
    const ok = res.status === 200 || res.status === 206
    return {
      ok,
      status: res.status,
      finalUrl: res.url ?? url,
      size:
        Number.isFinite(total) && total > 0
          ? total
          : res.status === 200 && Number.isFinite(resLen) && resLen > 0
            ? resLen
            : null,
      filename: filenameFromUrl(url, res.headers.get('content-disposition')),
      acceptRanges: res.status === 206 || ranges
    }
  } catch {
    return fail
  }
}
