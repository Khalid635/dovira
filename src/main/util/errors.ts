export interface FriendlyError {
  /** Stable code the UI maps to a localized message (see i18n error.* keys). */
  code: string
  /** Raw engine message, kept for "Copy details". */
  raw: string
}

/**
 * Map a raw engine/network error to a stable code.
 * The UI never shows raw aria2 output directly (§7.8).
 */
export function mapEngineError(raw: string): FriendlyError {
  const s = raw.toLowerCase()
  if (
    s.includes('no space') ||
    s.includes('not enough space') ||
    s.includes('disk full') ||
    s.includes('no space left')
  ) {
    return { code: 'no-space', raw }
  }
  // Phase 4: yt-dlp skipped a video already in the download archive.
  if (s.includes('has already been recorded in the archive')) {
    return { code: 'already-downloaded', raw }
  }
  // v1.6: a missing engine binary must win over the generic
  // 'not found' below — "ffmpeg not found" is an engine problem, not
  // a missing video.
  if (
    s.includes('enoent') ||
    ((s.includes('aria2c') || s.includes('ffmpeg') || s.includes('yt-dlp')) &&
      (s.includes('not found') || s.includes('no such file')))
  ) {
    return { code: 'engine-missing', raw }
  }
  // yt-dlp finished downloading but Windows locked the file while it was
  // being renamed into place (Defender/indexer). The queue retries the
  // rename itself; this code is only reached when that also fails.
  if (s.includes('unable to rename file')) {
    return { code: 'rename-locked', raw }
  }
  // yt-dlp video errors (§7.8).
  if (
    s.includes('video unavailable') ||
    s.includes('this video is unavailable') ||
    s.includes('private video') ||
    s.includes('this video is private') ||
    s.includes('has been removed') ||
    s.includes('has been deleted')
  ) {
    return { code: 'unavailable', raw }
  }
  // Fix 2(d): a 404 must win over login-required — a message carrying
  // both (e.g. '404 Not Found — Sign in to confirm your age') is a
  // missing video, not a login wall.
  // v1.6: the status needs context ("HTTP Error 404", "404 Not
  // Found") — a bare '404' substring also matches video ids and byte
  // counts. 'gone' (410) is its own code: the link existed and was
  // removed on purpose, so relink is the useful next step.
  if (/http error 410|410 gone|http\/\d(?:\.\d)? 410/.test(s)) {
    return { code: 'gone', raw }
  }
  if (
    /http error 404|404 not found|http\/\d(?:\.\d)? 404|resource was not found|file not found/.test(
      s
    )
  ) {
    return { code: 'not-found', raw }
  }
  if (
    s.includes('sign in') ||
    s.includes('log in') ||
    s.includes('login required') ||
    s.includes('confirm your age') ||
    s.includes('age-restricted') ||
    s.includes('age restricted')
  ) {
    return { code: 'login-required', raw }
  }
  if (s.includes('drm') || s.includes('encrypted')) return { code: 'drm', raw }
  if (
    s.includes('unsupported url') ||
    s.includes('no video formats found') ||
    s.includes('requested format is not available') ||
    s.includes('format is not available')
  ) {
    return { code: 'unsupported', raw }
  }
  if (
    s.includes('econnreset') ||
    s.includes('etimedout') ||
    s.includes('enotfound') ||
    s.includes('econnrefused') ||
    s.includes('econnaborted') ||
    s.includes('network') ||
    s.includes('unable to connect') ||
    s.includes('connection') ||
    s.includes('timed out') ||
    s.includes('name resolution') ||
    s.includes('remote host') ||
    // v1.6: yt-dlp transport failures. "Unable to download webpage"
    // used to fall through to 'unknown' (and, in the old yt-dlp
    // mapper, to login-required via the "age" in "webpage").
    s.includes('unable to download webpage') ||
    s.includes('unable to download api page') ||
    s.includes('unable to download json metadata') ||
    s.includes('urlopen error') ||
    s.includes('getaddrinfo') ||
    s.includes('could not resolve') ||
    s.includes('temporary failure in name resolution')
  ) {
    return { code: 'network', raw }
  }
  if (s.includes('403') || s.includes('forbidden')) {
    return { code: 'forbidden', raw }
  }
  if (s.includes('401') || s.includes('unauthorized')) {
    return { code: 'auth', raw }
  }
  return { code: 'unknown', raw }
}

/**
 * Issue #5 — local-model Test failure reasons.
 * The Test button used to show only ok/fail; the failure reason is now
 * surfaced (unreachable / timeout / bad answer).
 */
export type LocalModelTestError = 'timeout' | 'unreachable' | 'bad-answer'

export function classifyLocalModelTestError(err: unknown): LocalModelTestError {
  if (err instanceof Error && err.name === 'AbortError') return 'timeout'
  if (err instanceof SyntaxError) return 'bad-answer'
  return 'unreachable'
}
