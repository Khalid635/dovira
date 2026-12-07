/**
 * v1.6 (Resilience) — download error taxonomy.
 *
 * One place decides what a failure MEANS: a user-meaningful category, the
 * stable error code the UI localizes (error.* i18n keys), whether an
 * automatic retry can ever help (permanent failures must not burn the
 * retry budget — a 404 retried three times is still a 404), and the
 * action the UI should offer next (retry / relink / free space / ...).
 *
 * Inputs, in order of authority:
 *   1. an explicit code override (callers that already know, e.g. the
 *      yt-dlp engine's YtDlpError codes);
 *   2. aria2's numeric errorCode from tellStatus;
 *   3. an HTTP status found in the message with real context
 *      ("HTTP Error 404", "HTTP/1.1 403", "status 410") — never a bare
 *      3-digit substring, which would match video ids and byte counts;
 *   4. the text mapping in util/errors.ts (mapEngineError).
 *
 * Pure module — no I/O, unit-testable standalone. The renderer mirrors
 * the code → action half in util/errorActions.ts; a parity test keeps
 * the two in step.
 */
import { mapEngineError } from './errors.ts'

/**
 * A bare origin — scheme + host with no path or query
 * ("https://www.facebook.com/"). It is a site's homepage, never a
 * video link; engines reject it with a cryptic "Unsupported URL", so
 * callers classify it up front with the clearer 'bare-origin' code.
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

export type ErrorCategory =
  | 'network-unreachable'
  | 'timeout'
  | 'http-403'
  | 'http-404'
  | 'http-410'
  | 'http-permanent'
  | 'auth'
  | 'login-required'
  | 'unavailable'
  | 'drm'
  | 'unsupported'
  | 'disk-full'
  | 'permission'
  | 'name-conflict'
  | 'checksum-mismatch'
  | 'engine-missing'
  | 'rename-locked'
  | 'resume-mismatch'
  | 'already-downloaded'
  | 'unknown'

/** The next step the UI offers for a failure. */
export type ErrorAction =
  | 'retry'
  | 'relink'
  | 'check-link'
  | 'cookies'
  | 'free-space'
  | 'check-folder'
  | 'rename'
  | 'restart'
  | 'none'

export interface ClassifiedError {
  category: ErrorCategory
  /** Stable code the UI maps to a localized message (error.* keys). */
  code: string
  /** True when retrying the same request cannot succeed — no auto-retry. */
  permanent: boolean
  /** Suggested next step for the user. */
  action: ErrorAction
  /** Raw engine message, kept for the drawer's details line. */
  raw: string
}

interface Taxon {
  category: ErrorCategory
  code: string
  permanent: boolean
  action: ErrorAction
}

/** code → taxon, for code overrides and the text-mapping fallback. */
const BY_CODE: Record<string, Taxon> = {
  'no-space': { category: 'disk-full', code: 'no-space', permanent: true, action: 'free-space' },
  permission: {
    category: 'permission',
    code: 'permission',
    permanent: true,
    action: 'check-folder'
  },
  'checksum-mismatch': {
    category: 'checksum-mismatch',
    code: 'checksum-mismatch',
    permanent: true,
    action: 'restart'
  },
  'engine-missing': {
    category: 'engine-missing',
    code: 'engine-missing',
    permanent: true,
    action: 'none'
  },
  engine: { category: 'engine-missing', code: 'engine-missing', permanent: true, action: 'none' },
  'rename-locked': {
    category: 'rename-locked',
    code: 'rename-locked',
    permanent: false,
    action: 'retry'
  },
  unavailable: {
    category: 'unavailable',
    code: 'unavailable',
    permanent: true,
    action: 'check-link'
  },
  'not-found': { category: 'http-404', code: 'not-found', permanent: true, action: 'relink' },
  gone: { category: 'http-410', code: 'gone', permanent: true, action: 'relink' },
  'login-required': {
    category: 'login-required',
    code: 'login-required',
    permanent: true,
    action: 'cookies'
  },
  auth: { category: 'auth', code: 'auth', permanent: true, action: 'cookies' },
  forbidden: { category: 'http-403', code: 'forbidden', permanent: true, action: 'cookies' },
  'http-permanent': {
    category: 'http-permanent',
    code: 'http-permanent',
    permanent: true,
    action: 'check-link'
  },
  drm: { category: 'drm', code: 'drm', permanent: true, action: 'none' },
  unsupported: {
    category: 'unsupported',
    code: 'unsupported',
    permanent: true,
    action: 'check-link'
  },
  'unsupported-url': {
    category: 'unsupported',
    code: 'unsupported-url',
    permanent: true,
    action: 'check-link'
  },
  'invalid-url': {
    category: 'unsupported',
    code: 'invalid-url',
    permanent: true,
    action: 'check-link'
  },
  'bare-origin': {
    category: 'unsupported',
    code: 'bare-origin',
    permanent: true,
    action: 'check-link'
  },
  network: { category: 'network-unreachable', code: 'network', permanent: false, action: 'retry' },
  timeout: { category: 'timeout', code: 'timeout', permanent: false, action: 'retry' },
  'name-conflict': {
    category: 'name-conflict',
    code: 'name-conflict',
    permanent: true,
    action: 'rename'
  },
  'resume-state-mismatch': {
    category: 'resume-mismatch',
    code: 'resume-state-mismatch',
    permanent: true,
    action: 'restart'
  },
  'already-downloaded': {
    category: 'already-downloaded',
    code: 'already-downloaded',
    permanent: true,
    action: 'none'
  },
  'empty-recording': { category: 'unknown', code: 'unknown', permanent: true, action: 'none' },
  unknown: { category: 'unknown', code: 'unknown', permanent: false, action: 'retry' }
}

/**
 * aria2 errorCode → taxon (aria2 manual, "exit status" table).
 * Codes not listed fall through to HTTP-status / text mapping.
 */
const BY_ARIA2_CODE: Record<string, Taxon> = {
  '2': BY_CODE['timeout'],
  '3': BY_CODE['not-found'],
  '4': BY_CODE['not-found'],
  '5': BY_CODE['network'], // download speed too slow — transient
  '6': BY_CODE['network'], // network problem
  '8': BY_CODE['network'], // resume not supported — a fresh retry restarts cleanly
  '9': BY_CODE['no-space'],
  '10': BY_CODE['resume-state-mismatch'], // piece length was different
  '11': { category: 'unknown', code: 'unknown', permanent: true, action: 'none' },
  '12': { category: 'unknown', code: 'unknown', permanent: true, action: 'none' },
  '13': BY_CODE['name-conflict'], // file already exists
  '14': BY_CODE['rename-locked'],
  '15': BY_CODE['permission'], // could not open file
  '16': BY_CODE['permission'], // could not create/truncate file
  '17': BY_CODE['permission'], // file I/O error
  '18': BY_CODE['permission'], // could not create directory
  '19': BY_CODE['network'], // name resolution failed
  '20': BY_CODE['unsupported'], // could not parse metalink
  '21': BY_CODE['network'], // FTP command failed
  '22': BY_CODE['network'], // bad HTTP response header — often transient
  '23': BY_CODE['http-permanent'], // too many redirects
  '24': BY_CODE['auth'], // HTTP authorization failed
  '25': BY_CODE['unsupported'], // could not parse bencoded file
  '26': BY_CODE['unsupported'], // torrent corrupted / missing info
  '27': BY_CODE['unsupported'], // magnet URI was bad
  '28': BY_CODE['engine-missing'], // bad option — an app/engine problem
  '32': BY_CODE['checksum-mismatch']
}

/** HTTP status → taxon. 5xx, 408 and 429 are transient (retryable). */
function taxonForHttpStatus(status: number): Taxon | null {
  switch (status) {
    case 400:
    case 405:
    case 451:
      return BY_CODE['http-permanent']
    case 401:
      return BY_CODE['auth']
    case 403:
      return BY_CODE['forbidden']
    case 404:
      return BY_CODE['not-found']
    case 410:
      return BY_CODE['gone']
    case 408:
      return BY_CODE['timeout']
    case 429:
      return BY_CODE['network']
    default:
      return status >= 500 && status <= 599 ? BY_CODE['network'] : null
  }
}

/**
 * Extract an HTTP status ONLY with real context. A bare "404" substring
 * would match video ids ("...404..."), byte counts and timestamps —
 * that class of false positive is exactly what this guards against.
 */
export function httpStatusFromMessage(raw: string): number | null {
  const patterns = [
    /http error (\d{3})/i,
    /http\/\d(?:\.\d)? (\d{3})/i,
    /status(?:\s*code)?\s*[:=]?\s*(\d{3})/i,
    /response code (\d{3})/i,
    /returned (\d{3})\b/i
  ]
  for (const p of patterns) {
    const m = raw.match(p)
    if (m) {
      const n = Number(m[1])
      if (n >= 100 && n <= 599) return n
    }
  }
  return null
}

/**
 * Classify a download failure. `codeOverride` wins when it names a
 * known code; then aria2's numeric code; then an HTTP status with
 * context; then the text mapping.
 */
export function classifyDownloadError(input: {
  raw: string
  aria2Code?: string | null
  codeOverride?: string | null
}): ClassifiedError {
  const raw = input.raw ?? ''
  const finish = (t: Taxon): ClassifiedError => ({ ...t, raw })

  if (input.codeOverride && BY_CODE[input.codeOverride]) {
    return finish(BY_CODE[input.codeOverride])
  }
  const status = httpStatusFromMessage(raw)
  // aria2 reports HTTP failures under vague codes (22 = "bad HTTP
  // response header") while the real status sits in the message
  // ("The response status is not successful. status=403"). For those
  // vague codes the HTTP status is the more precise signal — a 403
  // must classify as forbidden (permanent, cookies action), not as
  // a transient network error that burns retries.
  const VAGUE_ARIA2_CODES = new Set(['5', '6', '8', '21', '22'])
  if (status !== null && input.aria2Code && VAGUE_ARIA2_CODES.has(input.aria2Code)) {
    const t = taxonForHttpStatus(status)
    if (t) return finish(t)
  }
  if (input.aria2Code && BY_ARIA2_CODE[input.aria2Code]) {
    return finish(BY_ARIA2_CODE[input.aria2Code])
  }
  if (status !== null) {
    const t = taxonForHttpStatus(status)
    if (t) return finish(t)
  }
  const mapped = mapEngineError(raw)
  return finish(BY_CODE[mapped.code] ?? BY_CODE['unknown'])
}

/**
 * Every code the taxonomy can EMIT (taxon codes, not input aliases
 * like 'engine' or 'empty-recording') — the renderer parity test
 * checks each one has a localized message and a suggested action.
 */
export const TAXONOMY_CODES: readonly string[] = [
  ...new Set(Object.values(BY_CODE).map((t) => t.code))
]
