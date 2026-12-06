/**
 * v1.8 (Signature core) — data-cost intelligence.
 *
 * Pure functions, no Electron/DB dependency: cost estimation in taka,
 * local-route (BDIX/LAN) host detection, night-window math, and the
 * budget-gate decision. The queue owns the side effects (pausing,
 * resuming, ledger writes); this module only decides.
 *
 * Conventions: 1 GB = 1e9 bytes (how BD operators bill data packs).
 * Days are LOCAL calendar days ("YYYY-MM-DD"); a night window that
 * crosses midnight is keyed by the date it STARTS.
 */

export const BYTES_PER_GB = 1_000_000_000

/** Estimated cost in taka for `bytes` at `ratePerGb` taka/GB. */
export function estimateCostTaka(bytes: number, ratePerGb: number): number {
  if (!Number.isFinite(bytes) || bytes <= 0 || !Number.isFinite(ratePerGb) || ratePerGb <= 0) {
    return 0
  }
  return (bytes / BYTES_PER_GB) * ratePerGb
}

/** GB setting -> bytes (0 stays 0 = feature off). */
export function gbToBytes(gb: number): number {
  if (!Number.isFinite(gb) || gb <= 0) return 0
  return Math.round(gb * BYTES_PER_GB)
}

/**
 * Is this hostname a local route? Private/reserved IP ranges,
 * localhost, *.local (mDNS), and the user's own local-host list
 * (suffix match, so "bdix.example" also covers "cdn.bdix.example").
 * BDIX peering itself is invisible from a hostname — the user list
 * is how known BDIX mirrors get marked.
 */
export function isLocalHost(
  hostname: string | null | undefined,
  localHosts: string[] = []
): boolean {
  if (!hostname) return false
  const host = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
  if (!host) return false
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.localhost')) return true
  if (isPrivateIp(host)) return true
  for (const entry of localHosts) {
    const e = entry.trim().toLowerCase().replace(/^\.+/, '')
    if (!e) continue
    if (host === e || host.endsWith(`.${e}`)) return true
  }
  return false
}

/** Private / loopback / link-local IPv4 + IPv6 literal check. */
export function isPrivateIp(host: string): boolean {
  const h = host.trim().toLowerCase()
  // IPv6 literals (hostname from URL keeps brackets stripped by URL API).
  if (h.includes(':')) {
    if (h === '::1' || h === '::') return true
    if (h.startsWith('fe80:') || h.startsWith('fe80::')) return true // link-local
    if (/^f[cd][0-9a-f]{2}:/.test(h)) return true // unique-local fc00::/7
    return false
  }
  const parts = h.split('.')
  if (parts.length !== 4) return false
  const nums = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : NaN))
  if (nums.some((n) => !Number.isFinite(n) || n < 0 || n > 255)) return false
  const [a, b] = nums as [number, number, number, number]
  if (a === 10) return true // 10.0.0.0/8
  if (a === 127) return true // loopback
  if (a === 172 && b >= 16 && b <= 31) return true // 172.16.0.0/12
  if (a === 192 && b === 168) return true // 192.168.0.0/16
  if (a === 169 && b === 254) return true // link-local
  if (a === 100 && b >= 64 && b <= 127) return true // CGNAT 100.64.0.0/10 (BD ISPs!)
  if (a === 0) return true
  return false
}

/** Local calendar day key "YYYY-MM-DD" for a Date. */
export function dayKey(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/** Local calendar month key "YYYY-MM" for a Date. */
export function monthKey(d: Date): string {
  return dayKey(d).slice(0, 7)
}

export interface NightWindow {
  /** "HH:MM" local start. */
  start: string
  /** "HH:MM" local end (may be <= start = crosses midnight). */
  end: string
}

function minutesOf(hhmm: string): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim())
  if (!m) return -1
  const h = Number(m[1])
  const min = Number(m[2])
  if (h < 0 || h > 23 || min < 0 || min > 59) return -1
  return h * 60 + min
}

export interface NightWindowState {
  /** Inside the window right now. */
  inside: boolean
  /**
   * The ledger days the CURRENT (or most recent) window spans —
   * [startDay] for same-day windows, [startDay, endDay] across
   * midnight. Night-cap accounting sums these days but only counts
   * bytes recorded while inside a window (the queue buckets by
   * window key, see nightKeyFor).
   */
  days: string[]
  /** Window identity: the start day's key (stable across midnight). */
  windowKey: string
  /** Epoch ms when the current/next window boundary flips. */
  nextBoundaryAt: number
}

/**
 * Where `now` sits relative to the night window. A window with
 * start == end is treated as "always inside" (a full-day window is
 * the only sane reading of 02:00-02:00).
 */
export function nightWindowState(now: Date, w: NightWindow): NightWindowState {
  const startMin = minutesOf(w.start)
  const endMin = minutesOf(w.end)
  const nowMin = now.getHours() * 60 + now.getMinutes()
  const crosses = endMin <= startMin
  const inside =
    startMin === endMin
      ? true
      : crosses
        ? nowMin >= startMin || nowMin < endMin
        : nowMin >= startMin && nowMin < endMin

  const startOf = (base: Date, mins: number): Date => {
    const d = new Date(base.getFullYear(), base.getMonth(), base.getDate(), 0, mins, 0, 0)
    return d
  }
  // The window instance relevant to `now`: if inside a crossing
  // window after midnight, it started yesterday.
  let windowStart: Date
  if (inside && crosses && nowMin < endMin) {
    const yesterday = new Date(now)
    yesterday.setDate(yesterday.getDate() - 1)
    windowStart = startOf(yesterday, startMin)
  } else if (inside || nowMin < startMin) {
    windowStart = startOf(now, startMin)
  } else {
    const tomorrow = new Date(now)
    tomorrow.setDate(tomorrow.getDate() + 1)
    windowStart = startOf(tomorrow, startMin)
  }
  const windowEnd = new Date(windowStart)
  windowEnd.setMinutes(
    windowEnd.getMinutes() + (crosses ? endMin + 1440 - startMin : endMin - startMin)
  )
  const days = [dayKey(windowStart)]
  if (dayKey(windowEnd) !== days[0]) days.push(dayKey(windowEnd))
  return {
    inside,
    days,
    windowKey: dayKey(windowStart),
    nextBoundaryAt: inside ? windowEnd.getTime() : windowStart.getTime()
  }
}

export type HoldReason = 'outside-window' | 'budget-exhausted' | 'night-cap' | null

export interface BudgetGateInput {
  /** Monthly budget bytes (0 = no budget). */
  budgetBytes: number
  /** Metered bytes already used this month. */
  monthBytes: number
  nightEnabled: boolean
  inNightWindow: boolean
  /** Per-night cap bytes (0 = no cap). */
  nightCapBytes: number
  /** Metered bytes used in the current night window. */
  nightBytes: number
}

/**
 * The gate decision for starting/continuing a METERED download.
 * Local-route downloads never consult this when the exemption is on
 * (the queue checks that first). Order: window first (a download
 * outside its window is held even with budget to spare), then the
 * monthly budget, then the per-night cap.
 */
export function budgetHoldReason(input: BudgetGateInput): HoldReason {
  if (input.nightEnabled && !input.inNightWindow) return 'outside-window'
  if (input.budgetBytes > 0 && input.monthBytes >= input.budgetBytes) return 'budget-exhausted'
  if (input.nightEnabled && input.nightCapBytes > 0 && input.nightBytes >= input.nightCapBytes) {
    return 'night-cap'
  }
  return null
}
