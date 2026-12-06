/**
 * v1.6 (Resilience): the suggested action for each failure code —
 * the renderer mirror of the main-process error taxonomy
 * (src/main/util/errorTaxonomy.ts). Every code the taxonomy can emit
 * must appear here (tests/error-taxonomy.test.ts enforces parity),
 * so a failed card/drawer always shows the right next step:
 * retry, relink, check the link, add cookies, free space, check the
 * folder, rename, restart from scratch, or nothing.
 */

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

export const ACTION_BY_CODE: Record<string, ErrorAction> = {
  network: 'retry',
  timeout: 'retry',
  forbidden: 'cookies',
  'not-found': 'relink',
  gone: 'relink',
  'http-permanent': 'check-link',
  auth: 'cookies',
  'login-required': 'cookies',
  unavailable: 'check-link',
  drm: 'none',
  unsupported: 'check-link',
  'unsupported-url': 'check-link',
  'invalid-url': 'check-link',
  'bare-origin': 'check-link',
  'no-space': 'free-space',
  permission: 'check-folder',
  'name-conflict': 'rename',
  'checksum-mismatch': 'restart',
  'engine-missing': 'none',
  'rename-locked': 'retry',
  'resume-state-mismatch': 'restart',
  'already-downloaded': 'none',
  unknown: 'retry'
}

/** The i18n key for a code's action hint, or null when there is none. */
export function errorActionKey(code: string | null): string | null {
  if (!code) return null
  const action = ACTION_BY_CODE[code] ?? 'retry'
  return action === 'none' ? null : `errorAction.${action}`
}

export function errorAction(code: string | null): ErrorAction {
  if (!code) return 'none'
  return ACTION_BY_CODE[code] ?? 'retry'
}
