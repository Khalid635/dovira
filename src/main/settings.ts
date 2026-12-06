import type { DoviraDb } from './db.ts'
import type { Settings } from './types.ts'
import { isNamePresetId } from './smart/namePresets.ts'
import { getDefaultDownloadDir } from './util/paths.ts'

export const DEFAULT_SETTINGS: Settings = {
  downloadDir: getDefaultDownloadDir(),
  maxConcurrent: 3,
  speedLimitKBps: 0,
  autoRetry: 3,
  connectionsPerDownload: 8,
  language: 'bn',
  theme: 'light',
  accent: 'green',
  /** v0.7.0: one-time migration flag (see SettingsManager). */
  themeMigrated070: false,
  defaultVideoQuality: '1080',
  videoContainer: 'mp4',
  defaultAudioBitrate: '320',
  subtitleLang: 'en',
  engineAutoUpdate: true,
  /** One-time flag — flips an untouched engineAutoUpdate to the new ON default once (see SettingsManager). */
  engineAutoUpdateMigrated: false,
  // Phase 3
  cookieBrowser: 'none',
  cookiesFile: null,
  minimizeToTray: false,
  proxyUrl: '',
  schedulerEnabled: false,
  schedulerTime: '02:00',
  schedulerAction: 'none',
  lastSchedulerRun: null,
  clipboardWatch: false,
  // Phase 4
  playlistSkipDownloaded: false,
  embedMetadataDefault: false,
  // Phase 5
  extensionToken: '',
  // Security: safeStorage-encrypted Local API token (see tokenStore.ts).
  extensionTokenEncrypted: '',
  // Phase 6
  appUpdateCheck: true,
  appUpdateAutoDownload: false,
  // Phase 7 (v1.0) — Smart features. All rule-based and local; the
  // local-model hook is OFF by default and never bundles a model.
  smartOrganizer: true,
  organizerFolders: {
    Video: 'Video',
    Music: 'Music',
    Documents: 'Documents',
    Archives: 'Archives',
    Programs: 'Programs',
    Images: 'Images',
    Others: 'Others'
  },
  organizerOverrides: {},
  smartNaming: true,
  nameTemplate: '{title} [{height}p]',
  nameTemplatePreset: 'title-quality',
  smartDuplicates: true,
  smartDownload: true,
  localModelEnabled: false,
  localModelProvider: 'ollama',
  localModelEndpoint: 'http://127.0.0.1:11434',
  localModelName: 'llama3.2',
  // AI Assistant (post-v1.0, v1.1.0) — rule-based first; the local model
  // is an opt-in enhancement, default OFF.
  assistantEnabled: true,
  assistantLocalModel: false,
  // v1.2.0: guided in-app setup — first-run wizard, extension section, diagnostics.
  setupCompleted: false,
  extensionFloatingButton: true,
  extensionIntercept: false,
  // Next-level: AI auto quality pick (default ON) + auto subtitles (default OFF).
  autoQuality: true,
  autoSubtitles: false,
  // v1.6 (Resilience): mirror race on (no templates = original-only),
  // yt-dlp impersonation off until the user opts in.
  mirrorRaceEnabled: true,
  mirrorTemplates: [],
  ytdlpImpersonate: false,
  // v1.7: torrents open the file-selection dialog by default.
  torrentStartImmediately: false,
  // v1.8 (Signature core): data-cost intelligence — cost display off
  // until the user sets a rate; no budget until they set one.
  dataRatePerGb: 0,
  monthlyBudgetGb: 0,
  nightWindowEnabled: false,
  nightWindowStart: '02:00',
  nightWindowEnd: '06:00',
  nightCapGb: 0,
  localHosts: [],
  localExemptFromBudget: true,
  // v1.8: AI batch rules — local parser on, model refinement off.
  aiRulesEnabled: true,
  aiRulesUseModel: false,
  geminiApiKeyEncrypted: '',
  geminiApiKey: '',
  autoRenameClean: false,
  publisherVerify: true,
  // v1.8: RPC/CLI/webhook — everything off until the user opts in.
  rpcEnabled: false,
  rpcLanEnabled: false,
  rpcTokenEncrypted: '',
  rpcToken: '',
  webhookEnabled: false,
  webhookUrl: '',
  // v1.9 (LAN hostel cache): sharing OFF by default — no discovery,
  // no open port, until the user turns it on and pairs a peer.
  lanSharingEnabled: false,
  lanInstanceId: '',
  lanDisplayName: '',
  lanPrivacyMode: 'hash',
  lanAutoOffMinutes: 0,
  lanPort: 17542,
  lanSpeedCapKBps: 0,
  lanManualPeers: [],
  // v2.0 (Study pack): optional student module — OFF by default, so
  // a fresh install shows no Study UI anywhere.
  studyModeEnabled: false,
  studyTranslateBn: true,
  studyTranslateProvider: 'auto',
  studySubtitleLang: 'en',
  studyQuality: '',
  studyNotesEnabled: true,
  studyAnkiEnabled: true,
  studyClipPaddingSec: 5
}

const COOKIE_BROWSERS = ['none', 'chrome', 'edge', 'firefox', 'brave'] as const
const SCHEDULER_ACTIONS = ['none', 'shutdown', 'sleep'] as const

function isValidProxyUrl(v: string): boolean {
  return /^(https?|socks5h?|socks5):\/\//i.test(v)
}

function isValidSchedulerTime(v: string): boolean {
  return /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(v)
}

function clampQuality(v: unknown): string {
  // v1.6: 1440 joins the ladder — ultrawide/1440p tiers were
  // unselectable before (the dialog only offered fixed heights).
  return ['2160', '1440', '1080', '720', '480', '360'].includes(String(v)) ? String(v) : '1080'
}

function normalizeSettings(next: Settings): Settings {
  next.maxConcurrent = clampInt(next.maxConcurrent, 3, 1, 5)
  next.speedLimitKBps = clampInt(next.speedLimitKBps, 0, 0, 1_000_000)
  next.autoRetry = clampInt(next.autoRetry, 3, 0, 10)
  // Next-level: the manual cap now goes to 32 (was 16) — the new
  // adaptive fast class. Smart Download still overrides it when on.
  next.connectionsPerDownload = clampInt(next.connectionsPerDownload, 8, 1, 32)
  if (next.language !== 'en' && next.language !== 'bn') next.language = 'bn'
  if (next.theme !== 'dark' && next.theme !== 'light' && next.theme !== 'system') {
    next.theme = 'light'
  }
  if (!['green', 'blue', 'violet', 'orange', 'pink', 'system'].includes(next.accent)) {
    next.accent = 'green'
  }
  next.themeMigrated070 = next.themeMigrated070 === true
  next.defaultVideoQuality = clampQuality(next.defaultVideoQuality)
  if (next.videoContainer !== 'mp4' && next.videoContainer !== 'mkv') {
    next.videoContainer = 'mp4'
  }
  if (!['320', '192', '128'].includes(next.defaultAudioBitrate)) {
    next.defaultAudioBitrate = '320'
  }
  if (typeof next.subtitleLang !== 'string' || next.subtitleLang.length === 0) {
    next.subtitleLang = 'en'
  }
  next.engineAutoUpdate = next.engineAutoUpdate === true
  next.engineAutoUpdateMigrated = next.engineAutoUpdateMigrated === true
  if (typeof next.downloadDir !== 'string' || next.downloadDir.length === 0) {
    next.downloadDir = DEFAULT_SETTINGS.downloadDir
  }
  // Phase 3
  if (!COOKIE_BROWSERS.includes(next.cookieBrowser as (typeof COOKIE_BROWSERS)[number])) {
    next.cookieBrowser = 'none'
  }
  if (typeof next.cookiesFile !== 'string' && next.cookiesFile !== null) {
    next.cookiesFile = null
  }
  next.minimizeToTray = next.minimizeToTray === true
  if (typeof next.proxyUrl !== 'string') next.proxyUrl = ''
  else if (next.proxyUrl.length > 0 && !isValidProxyUrl(next.proxyUrl)) next.proxyUrl = ''
  next.schedulerEnabled = next.schedulerEnabled === true
  if (typeof next.schedulerTime !== 'string' || !isValidSchedulerTime(next.schedulerTime)) {
    next.schedulerTime = '02:00'
  }
  if (!SCHEDULER_ACTIONS.includes(next.schedulerAction as (typeof SCHEDULER_ACTIONS)[number])) {
    next.schedulerAction = 'none'
  }
  if (typeof next.lastSchedulerRun !== 'string' && next.lastSchedulerRun !== null) {
    next.lastSchedulerRun = null
  } else if (
    typeof next.lastSchedulerRun === 'string' &&
    !/^\d{4}-\d{2}-\d{2}$/.test(next.lastSchedulerRun)
  ) {
    next.lastSchedulerRun = null
  }
  next.clipboardWatch = next.clipboardWatch === true
  // Phase 4
  next.playlistSkipDownloaded = next.playlistSkipDownloaded === true
  next.embedMetadataDefault = next.embedMetadataDefault === true
  // Phase 5
  if (typeof next.extensionToken !== 'string') next.extensionToken = ''
  // Security: encrypted token blob (base64) — a non-string is corrupt, drop it.
  if (typeof next.extensionTokenEncrypted !== 'string') next.extensionTokenEncrypted = ''
  // Phase 6
  next.appUpdateCheck = next.appUpdateCheck === true
  next.appUpdateAutoDownload = next.appUpdateAutoDownload === true
  // Phase 7 (v1.0) — Smart features.
  next.smartOrganizer = next.smartOrganizer === true
  next.organizerFolders = normalizeOrganizerFolders(next.organizerFolders)
  next.organizerOverrides = normalizeOrganizerOverrides(next.organizerOverrides)
  next.smartNaming = next.smartNaming === true
  if (typeof next.nameTemplate !== 'string' || next.nameTemplate.trim().length === 0) {
    next.nameTemplate = '{title} [{height}p]'
  } else {
    next.nameTemplate = next.nameTemplate.trim().slice(0, 120)
  }
  if (!isNamePresetId(next.nameTemplatePreset)) next.nameTemplatePreset = 'title-quality'
  next.smartDuplicates = next.smartDuplicates === true
  next.smartDownload = next.smartDownload === true
  next.localModelEnabled = next.localModelEnabled === true
  if (next.localModelProvider !== 'ollama' && next.localModelProvider !== 'lmstudio') {
    next.localModelProvider = 'ollama'
  }
  if (typeof next.localModelEndpoint !== 'string') next.localModelEndpoint = ''
  else if (
    next.localModelEndpoint.length > 0 &&
    !/^https?:\/\/[^/]+/i.test(next.localModelEndpoint)
  ) {
    next.localModelEndpoint = ''
  }
  if (typeof next.localModelName !== 'string' || next.localModelName.trim().length === 0) {
    next.localModelName = 'llama3.2'
  } else {
    next.localModelName = next.localModelName.trim().slice(0, 80)
  }
  // AI Assistant (post-v1.0, v1.1.0).
  next.assistantEnabled = next.assistantEnabled === true
  next.assistantLocalModel = next.assistantLocalModel === true
  // v1.2.0: guided setup. The floating button defaults ON (IDM-style,
  // next-level) — only an explicit false turns it off, so a missing key
  // (fresh install, or a profile from before the toggle existed) is ON.
  next.setupCompleted = next.setupCompleted === true
  next.extensionFloatingButton = next.extensionFloatingButton !== false
  next.extensionIntercept = next.extensionIntercept === true
  // Next-level: AI auto quality / subtitles.
  next.autoQuality = next.autoQuality !== false
  next.autoSubtitles = next.autoSubtitles === true
  // v1.6 (Resilience): mirror race + impersonation. The race defaults
  // ON (missing key = on, like autoQuality); templates are validated
  // so a malformed entry can never reach the race.
  next.mirrorRaceEnabled = next.mirrorRaceEnabled !== false
  next.mirrorTemplates = normalizeMirrorTemplates(next.mirrorTemplates)
  next.ytdlpImpersonate = next.ytdlpImpersonate === true
  next.torrentStartImmediately = next.torrentStartImmediately === true
  // v1.8 (Signature core): data-cost + budget. Rates/budgets are
  // non-negative finite numbers; 0 disables each feature.
  next.dataRatePerGb = clampFloat(next.dataRatePerGb, 0, 0, 100_000)
  next.monthlyBudgetGb = clampFloat(next.monthlyBudgetGb, 0, 0, 100_000)
  next.nightWindowEnabled = next.nightWindowEnabled === true
  if (typeof next.nightWindowStart !== 'string' || !isValidSchedulerTime(next.nightWindowStart)) {
    next.nightWindowStart = '02:00'
  }
  if (typeof next.nightWindowEnd !== 'string' || !isValidSchedulerTime(next.nightWindowEnd)) {
    next.nightWindowEnd = '06:00'
  }
  next.nightCapGb = clampFloat(next.nightCapGb, 0, 0, 100_000)
  next.localHosts = normalizeLocalHosts(next.localHosts)
  next.localExemptFromBudget = next.localExemptFromBudget !== false
  // v1.8: AI rules + post-download intelligence.
  next.aiRulesEnabled = next.aiRulesEnabled !== false
  next.aiRulesUseModel = next.aiRulesUseModel === true
  if (typeof next.geminiApiKeyEncrypted !== 'string') next.geminiApiKeyEncrypted = ''
  if (typeof next.geminiApiKey !== 'string') next.geminiApiKey = ''
  next.autoRenameClean = next.autoRenameClean === true
  next.publisherVerify = next.publisherVerify !== false
  // v1.8: RPC/CLI/webhook. LAN binding only ever turns on explicitly.
  next.rpcEnabled = next.rpcEnabled === true
  next.rpcLanEnabled = next.rpcLanEnabled === true
  if (typeof next.rpcTokenEncrypted !== 'string') next.rpcTokenEncrypted = ''
  if (typeof next.rpcToken !== 'string') next.rpcToken = ''
  next.webhookEnabled = next.webhookEnabled === true
  if (typeof next.webhookUrl !== 'string') next.webhookUrl = ''
  else if (next.webhookUrl.length > 0 && !isValidWebhookUrl(next.webhookUrl)) next.webhookUrl = ''
  // v1.9 (LAN hostel cache): sharing only ever turns on explicitly;
  // the privacy mode falls back to hash-only on anything unexpected.
  next.lanSharingEnabled = next.lanSharingEnabled === true
  if (typeof next.lanInstanceId !== 'string') next.lanInstanceId = ''
  else next.lanInstanceId = next.lanInstanceId.trim().slice(0, 64)
  if (typeof next.lanDisplayName !== 'string') next.lanDisplayName = ''
  else next.lanDisplayName = next.lanDisplayName.trim().slice(0, 40)
  if (next.lanPrivacyMode !== 'hash' && next.lanPrivacyMode !== 'browse') {
    next.lanPrivacyMode = 'hash'
  }
  next.lanAutoOffMinutes = clampInt(next.lanAutoOffMinutes, 0, 0, 10080)
  next.lanPort = clampInt(next.lanPort, 17542, 1024, 65535)
  next.lanSpeedCapKBps = clampInt(next.lanSpeedCapKBps, 0, 0, 1_000_000)
  next.lanManualPeers = normalizeManualPeers(next.lanManualPeers)
  // v2.0 (Study pack): the master switch only ever turns on
  // explicitly; provider/quality fall back to safe values.
  next.studyModeEnabled = next.studyModeEnabled === true
  next.studyTranslateBn = next.studyTranslateBn !== false
  if (
    next.studyTranslateProvider !== 'auto' &&
    next.studyTranslateProvider !== 'gemini' &&
    next.studyTranslateProvider !== 'ollama'
  ) {
    next.studyTranslateProvider = 'auto'
  }
  if (typeof next.studySubtitleLang !== 'string' || next.studySubtitleLang.trim().length === 0) {
    next.studySubtitleLang = 'en'
  } else {
    next.studySubtitleLang = next.studySubtitleLang.trim().slice(0, 16)
  }
  next.studyQuality =
    next.studyQuality === '' || next.studyQuality == null ? '' : clampQuality(next.studyQuality)
  next.studyNotesEnabled = next.studyNotesEnabled !== false
  next.studyAnkiEnabled = next.studyAnkiEnabled !== false
  next.studyClipPaddingSec = clampInt(next.studyClipPaddingSec, 5, 0, 120)
  return next
}

/** Manual LAN peers — "host:port" entries, private hosts only make sense. */
function normalizeManualPeers(v: unknown): string[] {
  if (!Array.isArray(v)) return []
  const out: string[] = []
  for (const item of v) {
    if (typeof item !== 'string') continue
    const m = /^([a-zA-Z0-9.-]{1,253}):(\d{1,5})$/.exec(item.trim())
    if (!m) continue
    const port = Number(m[2])
    if (port < 1 || port > 65535) continue
    const entry = `${m[1].toLowerCase()}:${port}`
    if (!out.includes(entry)) out.push(entry)
    if (out.length >= 20) break
  }
  return out
}

function clampFloat(v: unknown, fallback: number, min: number, max: number): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : fallback
  return Math.min(max, Math.max(min, n))
}

function isValidWebhookUrl(v: string): boolean {
  try {
    const u = new URL(v)
    return u.protocol === 'http:' || u.protocol === 'https:'
  } catch {
    return false
  }
}

/** User-listed local/BDIX hostnames — bare hosts, suffix-matched later. */
function normalizeLocalHosts(v: unknown): string[] {
  if (!Array.isArray(v)) return []
  const out: string[] = []
  for (const item of v) {
    if (typeof item !== 'string') continue
    const host = item
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, '')
      .split('/')[0]
      .split(':')[0]
      .replace(/^\.+/, '')
    if (!host || host.length > 253) continue
    if (!/^[a-z0-9.-]+$/.test(host)) continue
    if (!out.includes(host)) out.push(host)
    if (out.length >= 50) break
  }
  return out
}

function normalizeMirrorTemplates(v: unknown): string[] {
  if (!Array.isArray(v)) return []
  const out: string[] = []
  for (const item of v) {
    if (typeof item !== 'string') continue
    const t = item.trim()
    if (!t || t.length > 500) continue
    if (!t.includes('{url}') && !t.includes('{urlEncoded}')) continue
    const probe = t
      .replaceAll('{urlEncoded}', encodeURIComponent('https://example.com/f.zip'))
      .replaceAll('{url}', 'https://example.com/f.zip')
    try {
      const u = new URL(probe)
      if (u.protocol !== 'http:' && u.protocol !== 'https:') continue
    } catch {
      continue
    }
    if (!out.includes(t)) out.push(t)
    if (out.length >= 10) break
  }
  return out
}

const ORGANIZER_CATEGORIES = [
  'Video',
  'Music',
  'Documents',
  'Archives',
  'Programs',
  'Images',
  'Others'
] as const

/** Folder name per category — every category keeps a valid folder name. */
function normalizeOrganizerFolders(v: unknown): Record<string, string> {
  const fallback: Record<string, string> = {}
  for (const c of ORGANIZER_CATEGORIES) fallback[c] = c
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return fallback
  const out: Record<string, string> = { ...fallback }
  for (const c of ORGANIZER_CATEGORIES) {
    const raw = (v as Record<string, unknown>)[c]
    if (typeof raw === 'string') {
      // A folder name, not a path — no separators, no traversal.
      const clean = raw
        .replace(/[<>:"/\\|?*]/g, '')
        .trim()
        .replace(/[. ]+$/, '')
      if (clean.length > 0 && clean !== '.' && clean !== '..') out[c] = clean.slice(0, 60)
    }
  }
  return out
}

/** User extension→category overrides — keys are bare extensions, values are categories. */
function normalizeOrganizerOverrides(v: unknown): Record<string, string> {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return {}
  const out: Record<string, string> = {}
  for (const [rawExt, rawCat] of Object.entries(v as Record<string, unknown>)) {
    const ext = String(rawExt)
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '')
    if (ext.length === 0 || ext.length > 12) continue
    if (typeof rawCat !== 'string') continue
    const cat = rawCat.trim()
    if ((ORGANIZER_CATEGORIES as readonly string[]).includes(cat)) out[ext] = cat
  }
  return out
}

function clampInt(v: unknown, fallback: number, min: number, max: number): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? Math.floor(v) : fallback
  return Math.min(max, Math.max(min, n))
}

export class SettingsManager {
  private cache: Settings
  // No parameter properties — Node's strip-only test runner cannot
  // parse them; explicit fields instead.
  private db: DoviraDb

  constructor(db: DoviraDb) {
    this.db = db
    const next: Settings = { ...DEFAULT_SETTINGS }
    for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[]) {
      const raw = db.getSetting(key)
      if (raw === null) continue
      try {
        const parsed: unknown = JSON.parse(raw)
        ;(next as unknown as Record<string, unknown>)[key] = parsed
      } catch {
        // Corrupt value — keep the default.
      }
    }
    normalizeSettings(next)
    // v0.7.0 one-time migration: Mint is the new default. Stored settings
    // from older versions say 'dark' (the old default); flip once so the
    // redesign is visible on first 0.7.0 launch. The flag stops this from
    // ever re-flipping after the user picks Dark themselves.
    if (!next.themeMigrated070) {
      next.theme = 'light'
      next.themeMigrated070 = true
      this.db.setSetting('theme', JSON.stringify('light'))
      this.db.setSetting('themeMigrated070', JSON.stringify(true))
    }
    // Engine auto-update migration: the toggle used to default OFF and
    // nothing read it (dead switch), so installed apps never updated
    // yt-dlp by themselves. From this version it defaults ON. Profiles
    // that never touched the toggle (no stored key) flip to ON once; an
    // explicit stored choice (true or false) is respected. The flag
    // stops this from ever re-flipping after the user turns it off.
    if (!next.engineAutoUpdateMigrated) {
      if (this.db.getSetting('engineAutoUpdate') === null) {
        next.engineAutoUpdate = true
        this.db.setSetting('engineAutoUpdate', JSON.stringify(true))
      }
      next.engineAutoUpdateMigrated = true
      this.db.setSetting('engineAutoUpdateMigrated', JSON.stringify(true))
    }
    this.cache = next
  }

  get(): Settings {
    return { ...this.cache }
  }

  update(patch: Partial<Settings>): Settings {
    const prev = this.cache
    // Invalid values fall back to the previous value, not the default —
    // the same pattern as language/theme/downloadDir above.
    const cleaned: Partial<Settings> = { ...patch }
    if (
      cleaned.proxyUrl !== undefined &&
      typeof cleaned.proxyUrl === 'string' &&
      cleaned.proxyUrl.length > 0 &&
      !isValidProxyUrl(cleaned.proxyUrl)
    ) {
      cleaned.proxyUrl = prev.proxyUrl
    }
    if (
      cleaned.schedulerTime !== undefined &&
      (typeof cleaned.schedulerTime !== 'string' || !isValidSchedulerTime(cleaned.schedulerTime))
    ) {
      cleaned.schedulerTime = prev.schedulerTime
    }
    if (
      cleaned.cookieBrowser !== undefined &&
      !COOKIE_BROWSERS.includes(cleaned.cookieBrowser as (typeof COOKIE_BROWSERS)[number])
    ) {
      cleaned.cookieBrowser = prev.cookieBrowser
    }
    if (
      cleaned.schedulerAction !== undefined &&
      !SCHEDULER_ACTIONS.includes(cleaned.schedulerAction as (typeof SCHEDULER_ACTIONS)[number])
    ) {
      cleaned.schedulerAction = prev.schedulerAction
    }
    // v1.8: night-window times + webhook URL fall back to the previous
    // value when invalid (same pattern as schedulerTime/proxyUrl).
    if (
      cleaned.nightWindowStart !== undefined &&
      (typeof cleaned.nightWindowStart !== 'string' ||
        !isValidSchedulerTime(cleaned.nightWindowStart))
    ) {
      cleaned.nightWindowStart = prev.nightWindowStart
    }
    if (
      cleaned.nightWindowEnd !== undefined &&
      (typeof cleaned.nightWindowEnd !== 'string' || !isValidSchedulerTime(cleaned.nightWindowEnd))
    ) {
      cleaned.nightWindowEnd = prev.nightWindowEnd
    }
    if (
      cleaned.webhookUrl !== undefined &&
      typeof cleaned.webhookUrl === 'string' &&
      cleaned.webhookUrl.length > 0 &&
      !isValidWebhookUrl(cleaned.webhookUrl)
    ) {
      cleaned.webhookUrl = prev.webhookUrl
    }
    const next: Settings = normalizeSettings({ ...this.cache, ...cleaned })
    // Invalid values fall back to the previous value, not the default.
    if (next.language !== 'en' && next.language !== 'bn') next.language = prev.language
    if (next.theme !== 'dark' && next.theme !== 'light' && next.theme !== 'system') {
      next.theme = prev.theme
    }
    if (typeof next.downloadDir !== 'string' || next.downloadDir.length === 0) {
      next.downloadDir = prev.downloadDir
    }
    for (const key of Object.keys(cleaned) as (keyof Settings)[]) {
      this.db.setSetting(key, JSON.stringify(next[key]))
    }
    this.cache = next
    return this.get()
  }
}
