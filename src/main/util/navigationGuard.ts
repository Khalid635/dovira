/**
 * Navigation / external-open guards for the app windows.
 *
 * The renderer only ever loads the bundled local page under a strict
 * CSP, so in practice every URL that reaches these guards is
 * app-generated. The allowlists are defense in depth: if a crafted
 * link or a future renderer bug ever produces a window-open or
 * navigation request, only plain http(s) may leave the app (opened in
 * the user's browser), custom schemes (`file:`, app-protocol
 * handlers, `javascript:`) are refused, and the windows stay pinned
 * to the app entry page.
 */

/** Only plain web URLs may be handed to the OS browser. */
export function isSafeExternalUrl(url: string): boolean {
  try {
    const u = new URL(url)
    return u.protocol === 'http:' || u.protocol === 'https:'
  } catch {
    return false
  }
}

/**
 * True when `url` is the app entry page itself (same protocol, host
 * and path; the query may differ — progress windows load the same
 * entry with `?progress=<id>`). Anything else is not an in-app
 * navigation.
 */
export function isAllowedAppNavigation(url: string, appEntryUrl: string): boolean {
  try {
    const target = new URL(url)
    const entry = new URL(appEntryUrl)
    return (
      target.protocol === entry.protocol &&
      target.host === entry.host &&
      target.pathname === entry.pathname
    )
  } catch {
    return false
  }
}
