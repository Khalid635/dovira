import { EventEmitter } from 'node:events'
import { createHash, randomUUID } from 'node:crypto'
import { app } from 'electron'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { basename, dirname, join } from 'node:path'
import type { DoviraDb } from './db.ts'
import type { SettingsManager } from './settings.ts'
import type { Aria2Manager } from './engines/aria2.ts'
import { pickHeight, pickSubtitles } from './smart/autoPick.ts'
import type { AssistantCommand } from './smart/assistantCommands.ts'
import {
  YtDlpManager,
  YtDlpError,
  rewriteLimitRate,
  ytdlpPartFiles,
  type YtDlpDownload,
  type YtDlpDownloadOpts
} from './engines/ytdlp.ts'
import { categorize, organizeDir, CATEGORIES, type Category } from './smart/categorize.ts'
import { sha256File } from './checksum.ts'
import { suggestName } from './smart/naming.ts'
import { AdaptiveNet } from './smart/adaptive.ts'
import { cookiesFileHash, FetchInfoCache } from './util/fetchInfoCache.ts'
import {
  askCategory,
  askLocalModel,
  testLocalModel,
  type LocalModelSettings
} from './smart/localModel.ts'
import {
  answerQuestion,
  buildModelPrompt,
  type AssistantAnswer,
  type AssistantSnapshot
} from './smart/assistant.ts'
import { findFileDuplicate, type DuplicateInfo } from './smart/duplicates.ts'
import {
  sanitizeFilename,
  resolveUniquePath,
  resolveDownloadPath,
  filenameFromUrl
} from './util/filename.ts'
import { applyPostDownloadSecurity, findMpCmdRun } from './security.ts'
import { classifyDownloadError } from './util/errorTaxonomy.ts'
import { mapEngineError } from './util/errors.ts'
import { unwrapUrl } from './util/unwrap.ts'
import { assessRelink, probeRelinkTarget } from './util/relink.ts'
import {
  fullSelection,
  normalizeSelection,
  parseTorrentMetadata,
  selectedBytes,
  shouldExpandSelection,
  torrentSelectOptions,
  type TorrentMetadata,
  type TorrentSelection
} from './util/torrent.ts'
import {
  buildMirrorCandidates,
  isMirrorEligible,
  makeMirrorProbe,
  raceMirrors,
  stripAuthHeaders
} from './smart/mirrors.ts'
import { diskFreeBytes, findBinary } from './util/paths.ts'
import { logMain } from './logger.ts'
import {
  budgetHoldReason,
  dayKey,
  estimateCostTaka,
  gbToBytes,
  isLocalHost,
  monthKey,
  nightWindowState
} from './smart/dataCost.ts'
import { applyBatchRule, parseBatchRule, type RuleItem } from './smart/batchRules.ts'
import { refineRuleWithModel } from './smart/ruleModel.ts'
import { cleanReleaseName } from './smart/renameClean.ts'
import { computeFrameHash } from './smart/frameHash.ts'
import { isDuplicateContent } from './smart/perceptual.ts'
import {
  parseGithubReleaseUrl,
  parseReleaseAssets,
  publisherSha256,
  releaseApiUrl
} from './util/githubDigest.ts'
import { buildWebhookEvent, sendWebhook } from './webhook.ts'
import { GEMINI_KEY_KEYS, loadSecret } from './secretStore.ts'
import { lanFetchFile } from './lan/lanClient.ts'
import { safeJoin } from './lan/netUtil.ts'
import type { LanManager } from './lan/lanManager.ts'
import type { StudyManager } from './study/studyManager.ts'
import type { TokenCrypto } from './tokenStore.ts'
import type { RpcAddOptions, RpcQueuePort, RpcStatusShape } from './rpcServer.ts'
import type {
  AddOptions,
  BatchRule,
  BudgetStatus,
  DownloadCategory,
  DownloadInfo,
  DownloadKind,
  FetchInfoResult,
  FileChecksumResult,
  LanFetchFile,
  NameConflictChoice,
  PlainFileInfo,
  ProgressEvent,
  PublisherVerifyResult,
  RelinkResult,
  RuleVerdict,
  StatusEvent,
  ToastEvent,
  TorrentPriority
} from './types.ts'

interface ActiveEntry {
  gid?: string
  ytdlpJob?: YtDlpDownload
  lastPersistedAt?: number
  /** v1.7: last getPeers poll (swarm detail cadence ~2s). */
  lastPeerPollAt?: number
  /** v1.9: aborts an in-flight LAN fetch (pause/cancel/remove). */
  lanAbort?: AbortController
}

const MIN_FREE_BYTES = 50 * 1024 * 1024
const MAX_ARIA2_RESTARTS = 3
/** Retry backoff between auto-retries: a short outage (up to ~25s) is bridged
 * without burning all retries in the first seconds. */
const RETRY_DELAYS_MS = [2000, 5000, 15000]

// Phase 7: same folder, ignoring a trailing slash and Windows case.
export function sameDir(a: string, b: string): boolean {
  const norm = (p: string): string => p.replace(/[\\/]+$/, '').toLowerCase()
  return norm(a) === norm(b)
}

/** Phase 4: magnet: links and .torrent file URLs go to aria2 as torrents. */
export function isTorrentUrl(url: string): boolean {
  if (url.startsWith('magnet:')) return true
  try {
    return new URL(url).pathname.toLowerCase().endsWith('.torrent')
  } catch {
    return false
  }
}

/** Phase 4: torrent name from a magnet link's dn= param, else a default. */
export function magnetName(url: string): string {
  try {
    const dn = new URL(url).searchParams.get('dn')
    if (dn) return dn
  } catch {
    // Fall through to the default name.
  }
  return 'torrent'
}

/** Phase 4: playlist/channel-looking URLs get a flat-playlist fetch first. */
export function looksLikePlaylist(url: string): boolean {
  try {
    const parsed = new URL(url)
    // v0.6.1: a watch URL with a video id is ONE video, even when it
    // carries list= (radio/mix) or start_radio=. Sending it through the
    // flat-playlist fetch makes yt-dlp resolve the whole mix and hang
    // past the 60s timeout (v0.6.0 bug: RDGMEM mix URLs failed 'unknown').
    if (parsed.searchParams.has('v')) return false
    if (parsed.searchParams.has('list')) return true
    const p = parsed.pathname
    return (
      p.includes('/playlist') ||
      p.includes('/channel/') ||
      p.includes('/@') ||
      p.includes('/c/') ||
      p.includes('/user/') ||
      p.includes('/playlists')
    )
  } catch {
    return false
  }
}

/**
 * yt-dlp download strategy, set by the docs/benchmark.md result.
 * false = yt-dlp's own downloader (-N 4); true = aria2 as external downloader.
 * Flip this after running the benchmark (Phase 2, week 3).
 */
const YTDLP_USE_ARIA2 = false

/** Plain-file extensions: these go to aria2 without a yt-dlp info attempt. */
const FILE_EXTS = new Set([
  'zip',
  'exe',
  'msi',
  'pdf',
  'doc',
  'docx',
  'xls',
  'xlsx',
  'ppt',
  'pptx',
  'mp3',
  'mp4',
  'mkv',
  'webm',
  'mov',
  'avi',
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'wav',
  'flac',
  'ogg',
  'opus',
  'm4a',
  '7z',
  'rar',
  'tar',
  'gz',
  'iso',
  'dmg',
  'apk',
  'epub',
  'txt',
  'csv',
  'json'
])

export function kindFromCategory(filename: string): DownloadKind {
  const category = categorize({ filename })
  if (category === 'Video') return 'video'
  if (category === 'Music') return 'audio'
  return 'file'
}

/** v1.5: a category string from the renderer, validated against the known set. */
export function validCategory(v: unknown): Category | null {
  return typeof v === 'string' && (CATEGORIES as readonly string[]).includes(v)
    ? (v as Category)
    : null
}

/** v1.5: runtime engine-detail defaults for a fresh DownloadInfo row. */
function freshEngineDetail(): Pick<
  DownloadInfo,
  | 'pieceBitfield'
  | 'numPieces'
  | 'pieceLength'
  | 'connections'
  | 'seeders'
  | 'retryCount'
  | 'peers'
  | 'leechers'
  | 'uploadBytes'
  | 'uploadSpeedBps'
  | 'ratio'
  | 'dhtEnabled'
  | 'topPeerDownBps'
  | 'topPeerUpBps'
> {
  return {
    pieceBitfield: null,
    numPieces: 0,
    pieceLength: 0,
    connections: 0,
    seeders: 0,
    retryCount: 0,
    peers: 0,
    leechers: 0,
    uploadBytes: 0,
    uploadSpeedBps: 0,
    ratio: 0,
    dhtEnabled: null,
    topPeerDownBps: 0,
    topPeerUpBps: 0
  }
}

/** v1.7: torrent-selection defaults for a fresh DownloadInfo row. */
function freshTorrent(): Pick<
  DownloadInfo,
  | 'torrentSelectionPending'
  | 'torrentFiles'
  | 'torrentSelected'
  | 'torrentPriorities'
  | 'torrentSelectionExpanded'
> {
  return {
    torrentSelectionPending: false,
    torrentFiles: [],
    torrentSelected: [],
    torrentPriorities: {},
    torrentSelectionExpanded: true
  }
}

/** v1.7: the persisted selection shape (DB JSON column). */
function torrentSelectionOf(d: DownloadInfo): TorrentSelection {
  return {
    selected: d.torrentSelected,
    priorities: d.torrentPriorities,
    expanded: d.torrentSelectionExpanded
  }
}

function torrentSelectionJson(d: DownloadInfo): string {
  return JSON.stringify(torrentSelectionOf(d))
}

/** v1.8: Signature-core defaults for a fresh DownloadInfo row. */
function freshSignature(): Pick<
  DownloadInfo,
  | 'isLocal'
  | 'publisherSha256'
  | 'publisherVerified'
  | 'frameHash'
  | 'duplicateOfId'
  | 'originalFilename'
  | 'suggestedName'
  | 'categorySuggested'
  | 'budgetPaused'
> {
  return {
    isLocal: false,
    publisherSha256: null,
    publisherVerified: null,
    frameHash: null,
    duplicateOfId: null,
    originalFilename: null,
    suggestedName: null,
    categorySuggested: null,
    budgetPaused: false
  }
}

/** v1.9: LAN-cache defaults for a fresh DownloadInfo row. */
function freshLan(): Pick<
  DownloadInfo,
  'lanPeerId' | 'lanPeerName' | 'lanHash' | 'lanFiles' | 'torrentInfoHash'
> {
  return {
    lanPeerId: null,
    lanPeerName: null,
    lanHash: null,
    lanFiles: [],
    torrentInfoHash: null
  }
}

/** v2.0: Study-pack defaults for a fresh DownloadInfo row. */
function freshStudy(): Pick<DownloadInfo, 'courseId' | 'courseModule' | 'courseIndex'> {
  return {
    courseId: null,
    courseModule: null,
    courseIndex: null
  }
}

/** v1.6: resilience defaults for a fresh DownloadInfo row. */
function freshResilience(): Pick<
  DownloadInfo,
  | 'nameConflict'
  | 'conflictExistingSize'
  | 'conflictExistingAt'
  | 'conflictOwnedLive'
  | 'connectionsOverride'
> {
  return {
    nameConflict: false,
    conflictExistingSize: null,
    conflictExistingAt: null,
    conflictOwnedLive: false,
    connectionsOverride: 0
  }
}

interface YtDlpState {
  partExists?: boolean
  ytdlExists?: boolean
  lastArgs?: string[]
  subtitles?: boolean
  subLang?: string
  embedThumbnail?: boolean
  audioBitrate?: string
  container?: string
  /** Phase 4: clip bounds (HH:MM:SS or seconds), null = no clip. */
  clipStart?: string | null
  clipEnd?: string | null
  /** Phase 4: --embed-metadata. */
  embedMetadata?: boolean
  /** Phase 4: subtitles destination. */
  subMode?: 'embed' | 'file' | 'both'
  /** Phase 4: also take auto-generated captions. */
  autoSubs?: boolean
  /** Phase 4: thumbnail-only (.jpg) download. */
  thumbnailOnly?: boolean
  /** Next-level: live-stream recording — save the raw stream as .ts. */
  liveRecord?: boolean
  /** Phase 4: skip via --download-archive. */
  useArchive?: boolean
  /** Phase 5: per-link extension cookies file (userData/ext-cookies/<id>.txt). */
  extCookiesFile?: string | null
  /** Phase 5: per-link User-Agent / Referer from the browser extension. */
  userAgent?: string | null
  referer?: string | null
}

export function parseYtDlpState(raw: string | null): YtDlpState | null {
  if (!raw) return null
  try {
    return JSON.parse(raw) as YtDlpState
  } catch {
    return null
  }
}

/**
 * Owns download state: the queue, concurrency, pause/resume/cancel/retry,
 * progress polling (~500ms, aria2 only — yt-dlp pushes progress events),
 * persistence cadence (status change + ~5s), disk-space checks and aria2
 * crash recovery. Plain Node — no Electron imports, so it can be tested
 * outside the app.
 */
export class QueueManager extends EventEmitter {
  private downloads = new Map<string, DownloadInfo>()
  private active = new Map<string, ActiveEntry>()
  private retryCount = new Map<string, number>()
  private pollTimer: ReturnType<typeof setInterval> | null = null
  private pumping = false
  private aria2Restarts = 0
  private shutDown = false
  private ytDlpArgs = new Map<string, string[]>()
  /** Phase 7: Smart Download — rolling speed samples + failure count. */
  private adaptive = new AdaptiveNet()
  /** Issue #1: in-memory fetchInfo cache (5-min TTL) — a repeat fetch of
   * the same link reuses the first result instead of re-running yt-dlp. */
  private fetchInfoCache = new FetchInfoCache<FetchInfoResult>()
  /** Phase 7: last live aria2 connection adjustment (10s cadence). */
  private lastAdaptiveAt = 0
  private lastAdaptiveConns = 0
  /**
   * Phase 5: per-link request headers (User-Agent / Referer / Cookie) the
   * browser extension sent for a plain-file (aria2) download. aria2 only
   * needs them at addUri time; a resume after an app restart re-sends
   * without them — login-walled plain files may then fail, which is a
   * documented v0.4 limitation. yt-dlp downloads persist theirs in
   * YtDlpState instead, so they survive restarts.
   */
  private extHeaders = new Map<string, string[]>()
  /**
   * Next-level: mirror URLs per plain-file download (Local API `mirrors`
   * field). Stored in memory only — a resume after an app restart
   * re-sends without them, like the per-link headers above.
   */
  private extMirrorUrls = new Map<string, string[]>()
  // ---------------------------------------------------------------
  // v1.8 (Signature core): data-budget machinery.
  // ---------------------------------------------------------------
  /** Last doneBytes seen per download (usage-delta accounting). */
  private usageSeen = new Map<string, number>()
  /** Bytes not yet flushed to the data_usage ledger. */
  private pendingUsage = { bytes: 0, localBytes: 0 }
  /** Current night-window usage bucket (persisted in the settings table). */
  private nightBucket = { windowKey: '', bytes: 0, localBytes: 0 }
  /** Metered bytes of the last finished night window (morning summary). */
  private lastNightBytes = 0
  /** Rows the user explicitly resumed — the budget gate leaves them alone. */
  private gateOverrides = new Set<string>()
  private budgetTimer: ReturnType<typeof setInterval> | null = null
  private lastBudgetFlushAt = 0
  /** safeStorage adapter for the Gemini key (set by index.ts). */
  private tokenCrypto: TokenCrypto | null = null
  /** v1.9: LAN cache manager (set by index.ts after construction). */
  private lanManager: LanManager | null = null
  /** v2.0: Study-pack manager (inert while Study mode is off). */
  private studyManager: StudyManager | null = null
  /** GitHub release digest cache: apiUrl -> assets (per app run). */
  private publisherCache = new Map<string, { name: string; digest: string | null }[]>()

  // No parameter properties — Node's strip-only test runner cannot
  // parse them; explicit fields instead.
  private db: DoviraDb
  private settings: SettingsManager
  private aria2: Aria2Manager | null
  private ytdlp: YtDlpManager | null

  constructor(
    db: DoviraDb,
    settings: SettingsManager,
    /**
     * Phase 6: aria2 is null on macOS/Linux when no source-built aria2c
     * is bundled — plain files then go through the yt-dlp fallback
     * (startYtDlpPlain) instead of failing. Windows always has aria2.
     */
    aria2: Aria2Manager | null,
    ytdlp: YtDlpManager | null = null
  ) {
    super()
    this.db = db
    this.settings = settings
    this.aria2 = aria2
    this.ytdlp = ytdlp
    // A fresh aria2 process has no session: anything mid-flight last time
    // comes back as paused, ready to resume (§4).
    for (const d of db.listDownloads()) {
      if (d.status === 'downloading' || d.status === 'fetching_info' || d.status === 'processing') {
        d.status = 'paused'
        db.updateDownload(d.id, { status: 'paused' })
      }
      this.downloads.set(d.id, d)
    }
    // v1.6: conflicted rows survive restarts — refresh their dialog
    // facts (the file at savePath may have changed while we were away).
    for (const d of this.downloads.values()) this.refreshConflictInfo(d)
    if (this.aria2) {
      this.aria2.onUnexpectedExit = () => void this.handleAria2Death()
    }
    // v1.8: restore the night-window usage bucket (budget gate state
    // must survive restarts mid-window) + usage baselines.
    try {
      const raw = db.getSetting('v18NightBucket')
      if (raw) {
        const parsed = JSON.parse(raw) as {
          windowKey?: string
          bytes?: number
          localBytes?: number
          lastNightBytes?: number
        }
        this.nightBucket = {
          windowKey: parsed.windowKey ?? '',
          bytes: parsed.bytes ?? 0,
          localBytes: parsed.localBytes ?? 0
        }
        this.lastNightBytes = parsed.lastNightBytes ?? 0
      }
    } catch {
      // A corrupt bucket just restarts night accounting — never fatal.
    }
    for (const d of this.downloads.values()) this.usageSeen.set(d.id, d.doneBytes)
    // v1.8: budget tick — usage accounting + gate enforcement every
    // 5s. unref() so it never keeps a test process alive.
    this.budgetTimer = setInterval(() => void this.budgetTick(), 5000)
    this.budgetTimer.unref?.()
  }

  /** v1.8: index.ts hands over the safeStorage adapter (Gemini key). */
  setTokenCrypto(crypto: TokenCrypto): void {
    this.tokenCrypto = crypto
  }

  /** v1.9: index.ts hands over the LAN cache manager. */
  setLanManager(mgr: LanManager): void {
    this.lanManager = mgr
  }

  /** v2.0: index.ts hands over the Study-pack manager. */
  setStudyManager(mgr: StudyManager): void {
    this.studyManager = mgr
  }

  /** v1.9: one download by id (LAN queue port). */
  getDownload(id: string): DownloadInfo | null {
    return this.downloads.get(id) ?? null
  }

  /** v1.9: completed downloads (the LAN index source). */
  listCompleted(): DownloadInfo[] {
    return [...this.downloads.values()].filter((d) => d.status === 'completed')
  }

  /**
   * v1.9: SHA-256 of a completed download's file — computed and
   * stored on first need (the LAN index hashes every shared file).
   */
  async ensureFileSha256(d: DownloadInfo): Promise<string | null> {
    if (d.sha256) return d.sha256
    if (!existsSync(d.savePath)) return null
    try {
      const sha = (await sha256File(d.savePath)).toLowerCase()
      d.sha256 = sha
      d.sha256CheckedAt = Date.now()
      this.db.updateDownload(d.id, { sha256: sha, sha256CheckedAt: d.sha256CheckedAt })
      return sha
    } catch {
      return null
    }
  }

  /** v1.9: absolute path of one torrent file (traversal-safe). */
  torrentFileAbsPath(d: DownloadInfo, torrentPath: string): string | null {
    return safeJoin(dirname(d.savePath), torrentPath)
  }

  /**
   * v1.9: the SHA-256 a URL's download is expected to have, when it
   * is knowable before downloading (GitHub release digest). Feeds
   * the LAN lookup — without a hash there is nothing privacy-safe
   * to ask peers about.
   */
  async expectedHashForUrl(url: string): Promise<string | null> {
    const ref = parseGithubReleaseUrl(url)
    if (!ref) return null
    const assets = await this.fetchReleaseAssets(ref)
    if (!assets) return null
    return publisherSha256(assets, ref.asset)
  }

  /** GitHub release assets (cached per run) — shared by verify + LAN lookup. */
  private async fetchReleaseAssets(
    ref: NonNullable<ReturnType<typeof parseGithubReleaseUrl>>
  ): Promise<{ name: string; digest: string | null }[] | null> {
    const apiUrl = releaseApiUrl(ref)
    const cached = this.publisherCache.get(apiUrl)
    if (cached) return cached
    try {
      // Unauthenticated GitHub API is 60 req/h per IP — behind CGNAT
      // (common in BD) that budget is shared and often gone. A
      // GITHUB_TOKEN in the environment raises it to 5000/h. The
      // token is read per call, never stored or logged.
      const ghToken = process.env.GITHUB_TOKEN?.trim()
      const res = await fetch(apiUrl, {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': 'DOVIRA',
          'X-GitHub-Api-Version': '2022-11-28',
          ...(ghToken ? { Authorization: `Bearer ${ghToken}` } : {})
        },
        signal: AbortSignal.timeout(15_000)
      })
      if (!res.ok) return null
      const assets = parseReleaseAssets((await res.json()) as unknown)
      this.publisherCache.set(apiUrl, assets)
      return assets
    } catch {
      return null
    }
  }

  /** v1.8: is this URL served over a local route (LAN/BDIX mirror)? */
  computeIsLocal(url: string): boolean {
    try {
      const host = new URL(url).hostname
      return isLocalHost(host, this.settings.get().localHosts)
    } catch {
      return false
    }
  }

  // ---------------------------------------------------------------
  // v1.8 (Signature core): data budget + night window.
  //
  // Accounting: every 5s the budget tick diffs each download's
  // doneBytes against the last seen value; positive deltas are data
  // that actually crossed the wire. Local-route bytes go to the
  // local bucket; metered bytes to the main bucket. Deltas flush to
  // the data_usage ledger (per local day) every ~10s and on status
  // changes. The night bucket counts only bytes recorded WHILE
  // inside the window, keyed by the window's start day.
  //
  // Gate: pump() never starts a metered download while the gate
  // holds (outside window / budget exhausted / night cap). Active
  // metered downloads are paused by the tick with budgetPaused=true
  // and auto-resume when the gate opens. An explicit user resume
  // (or RPC unpause) overrides the gate for that row until it
  // finishes or is paused again. Local downloads skip the gate
  // entirely when the exemption is on.
  // ---------------------------------------------------------------

  /** Metered bytes for gate math, honoring the local exemption. */
  private meteredMonthBytes(): number {
    const s = this.settings.get()
    const u = this.db.usageForMonth(monthKey(new Date()))
    const pending = s.localExemptFromBudget
      ? this.pendingUsage.bytes
      : this.pendingUsage.bytes + this.pendingUsage.localBytes
    return (s.localExemptFromBudget ? u.bytes : u.bytes + u.localBytes) + pending
  }

  private meteredNightBytes(): number {
    const s = this.settings.get()
    return s.localExemptFromBudget
      ? this.nightBucket.bytes
      : this.nightBucket.bytes + this.nightBucket.localBytes
  }

  /** Why the gate holds metered downloads right now (null = open). */
  private gateHoldReason(): 'outside-window' | 'budget-exhausted' | 'night-cap' | null {
    const s = this.settings.get()
    const budgetBytes = gbToBytes(s.monthlyBudgetGb)
    if (!s.nightWindowEnabled && budgetBytes <= 0) return null
    const win = nightWindowState(new Date(), {
      start: s.nightWindowStart,
      end: s.nightWindowEnd
    })
    return budgetHoldReason({
      budgetBytes,
      monthBytes: this.meteredMonthBytes(),
      nightEnabled: s.nightWindowEnabled,
      inNightWindow: win.inside,
      nightCapBytes: gbToBytes(s.nightCapGb),
      nightBytes: this.meteredNightBytes()
    })
  }

  /** May this row start/continue under the budget gate? */
  private gateAllows(d: DownloadInfo): boolean {
    const s = this.settings.get()
    if (d.isLocal && s.localExemptFromBudget) return true
    if (this.gateOverrides.has(d.id)) return true
    return this.gateHoldReason() === null
  }

  /** v1.8: budget state for the status strip + Settings meter. */
  budgetStatus(): BudgetStatus {
    const s = this.settings.get()
    const month = this.db.usageForMonth(monthKey(new Date()))
    const win = nightWindowState(new Date(), {
      start: s.nightWindowStart,
      end: s.nightWindowEnd
    })
    // Effective metered bytes (exemption-aware) — the meter must
    // agree with the gate: with the exemption off, local bytes count.
    const monthBytes = this.meteredMonthBytes()
    return {
      monthBytes,
      monthLocalBytes: month.localBytes + this.pendingUsage.localBytes,
      budgetBytes: gbToBytes(s.monthlyBudgetGb),
      nightEnabled: s.nightWindowEnabled,
      inNightWindow: win.inside,
      nightBytes: this.meteredNightBytes(),
      nightCapBytes: gbToBytes(s.nightCapGb),
      holdReason: this.gateHoldReason(),
      lastNightBytes: this.lastNightBytes,
      monthCostTaka: estimateCostTaka(monthBytes, s.dataRatePerGb)
    }
  }

  private persistNightBucket(): void {
    try {
      this.db.setSetting(
        'v18NightBucket',
        JSON.stringify({ ...this.nightBucket, lastNightBytes: this.lastNightBytes })
      )
    } catch {
      // Ledger persistence is best-effort; in-memory state still gates.
    }
  }

  /** Flush pending usage deltas to the ledger. */
  private flushUsage(): void {
    const { bytes, localBytes } = this.pendingUsage
    if (bytes <= 0 && localBytes <= 0) return
    this.pendingUsage = { bytes: 0, localBytes: 0 }
    this.lastBudgetFlushAt = Date.now()
    try {
      this.db.addUsage(dayKey(new Date()), bytes, localBytes)
    } catch {
      // A failed flush loses at most a few seconds of accounting.
    }
    this.persistNightBucket()
  }

  /**
   * The 5s budget tick: account progress deltas, roll the night
   * bucket at window boundaries, pause active metered downloads the
   * gate now holds, and release budget-paused rows when it opens.
   */
  private async budgetTick(): Promise<void> {
    if (this.shutDown) return
    const s = this.settings.get()
    const now = new Date()
    const win = nightWindowState(now, { start: s.nightWindowStart, end: s.nightWindowEnd })
    // Roll the night bucket when a new window instance begins.
    if (s.nightWindowEnabled && win.inside && this.nightBucket.windowKey !== win.windowKey) {
      if (this.nightBucket.windowKey) {
        this.lastNightBytes = this.meteredNightBytes()
      }
      this.nightBucket = { windowKey: win.windowKey, bytes: 0, localBytes: 0 }
      this.persistNightBucket()
    }
    // Account progress deltas.
    for (const d of this.downloads.values()) {
      const seen = this.usageSeen.get(d.id) ?? d.doneBytes
      const delta = d.doneBytes - seen
      if (delta > 0) {
        if (d.isLocal) {
          this.pendingUsage.localBytes += delta
          if (win.inside) this.nightBucket.localBytes += delta
        } else {
          this.pendingUsage.bytes += delta
          if (win.inside) this.nightBucket.bytes += delta
        }
      }
      this.usageSeen.set(d.id, d.doneBytes)
    }
    if (Date.now() - this.lastBudgetFlushAt >= 10_000) this.flushUsage()
    // Gate enforcement.
    const hold = this.gateHoldReason()
    if (hold !== null) {
      for (const d of [...this.downloads.values()]) {
        if (d.status !== 'downloading') continue
        if (d.isLocal && s.localExemptFromBudget) continue
        if (this.gateOverrides.has(d.id)) continue
        d.budgetPaused = true
        logMain('info', `budget gate (${hold}) pausing ${d.filename}`)
        await this.pauseInternal(d.id)
        this.emitStatus(d.id)
      }
    } else {
      let released = false
      for (const d of this.downloads.values()) {
        if (d.budgetPaused && d.status === 'paused') {
          d.budgetPaused = false
          d.status = 'queued'
          this.db.updateDownload(d.id, { status: 'queued' })
          this.emitStatus(d.id)
          released = true
        }
      }
      // Rows queued while the gate held (never started) must also
      // start when it opens — e.g. the user widened the night
      // window in Settings. pump() self-limits on slots.
      const hasQueued = [...this.downloads.values()].some((d) => d.status === 'queued')
      if (released || hasQueued) void this.pump()
    }
  }

  /**
   * Pause without the user-intent side effects (budget gate + RPC
   * pauseAll). The public pause() clears budgetPaused/override —
   * this one does not, so the gate can release the row later.
   */
  private async pauseInternal(id: string): Promise<boolean> {
    const d = this.downloads.get(id)
    if (!d) return false
    if (d.engine === 'ytdlp' || this.isFallbackRow(d)) {
      if (d.status !== 'downloading' && d.status !== 'processing') return false
      const entry = this.active.get(id)
      if (entry?.ytdlpJob) {
        entry.ytdlpJob.kill()
        this.active.delete(id)
      }
      const parts = ytdlpPartFiles(d.savePath)
      const prev = parseYtDlpState(d.ytdlpState) ?? {}
      const state: YtDlpState = {
        ...prev,
        partExists: parts.length > 0,
        ytdlExists: existsSync(`${d.savePath}.ytdl`),
        lastArgs: this.ytDlpArgs.get(id) ?? prev.lastArgs
      }
      d.status = 'paused'
      d.speedBps = 0
      d.etaSeconds = null
      d.ytdlpState = JSON.stringify(state)
      this.db.updateDownload(id, {
        status: 'paused',
        doneBytes: d.doneBytes,
        totalBytes: d.totalBytes,
        ytdlpState: d.ytdlpState
      })
      this.emitStatus(id)
      return true
    }
    if (d.status !== 'downloading') return false
    const entry = this.active.get(id)
    if (entry?.gid) {
      const aria2 = this.aria2
      if (aria2) {
        try {
          await aria2.pause(entry.gid)
        } catch {
          // Stale gid — local state still wins.
        }
      }
      this.active.delete(id)
    }
    d.status = 'paused'
    d.speedBps = 0
    d.etaSeconds = null
    this.db.updateDownload(id, {
      status: 'paused',
      doneBytes: d.doneBytes,
      totalBytes: d.totalBytes
    })
    this.emitStatus(id)
    return true
  }

  /**
   * Phase 6: a plain-file row running through the yt-dlp fallback because
   * aria2 is not available on this platform. Torrents are never fallback
   * rows — yt-dlp cannot download them, so they fail with
   * 'engine-missing' at startDownload instead.
   */
  private isFallbackRow(d: DownloadInfo): boolean {
    return this.aria2 === null && d.engine === 'aria2' && !isTorrentUrl(d.url)
  }

  /**
   * Phase 7: the speed limit that actually applies to a download — its own
   * per-download limit when set, else the global settings limit. 0 =
   * unlimited either way.
   */
  private effectiveLimitKBps(d: DownloadInfo): number {
    if (d.speedLimitKBps > 0) return d.speedLimitKBps
    return this.settings.get().speedLimitKBps
  }

  /**
   * Phase 7: apply the current limits to everything already running.
   * aria2 picks a new limit up live (changeGlobalOption for the global cap
   * + changeOption per active gid for its effective cap). yt-dlp cannot
   * change mid-flight — a running yt-dlp job keeps its old limit until it
   * is paused/resumed, when the stored args are rewritten (see
   * startYtDlp). Best-effort: a failed RPC never throws into the caller
   * (settings save must not break because aria2 blinked).
   */
  async applySpeedLimits(): Promise<void> {
    const aria2 = this.aria2
    if (!aria2 || !aria2.isReady()) return
    const global = this.settings.get().speedLimitKBps
    try {
      await aria2.changeGlobalOption({
        'max-overall-download-limit': global > 0 ? String(global * 1024) : '0'
      })
    } catch {
      // A restart racing this call — the next start applies the limit.
    }
    for (const [id, entry] of [...this.active.entries()]) {
      if (!entry.gid) continue
      const d = this.downloads.get(id)
      if (!d) continue
      const eff = this.effectiveLimitKBps(d)
      try {
        await aria2.changeOption(entry.gid, {
          'max-download-limit': eff > 0 ? String(eff * 1024) : '0'
        })
      } catch {
        // gid may be stale (aria2 restarted) — local state still wins.
      }
    }
  }

  /**
   * Phase 7: set a per-download speed limit (KB/s, 0 = use the global
   * limit). Persisted, so it survives restarts. An active aria2 download
   * picks it up immediately; a yt-dlp download picks it up on resume.
   */
  async setDownloadSpeedLimit(id: string, kbps: number): Promise<boolean> {
    const d = this.downloads.get(id)
    if (!d) return false
    const limit = Number.isFinite(kbps) ? Math.max(0, Math.min(1_000_000, Math.floor(kbps))) : 0
    d.speedLimitKBps = limit
    this.db.updateDownload(id, { speedLimitKBps: limit })
    const entry = this.active.get(id)
    if (entry?.gid && this.aria2?.isReady()) {
      try {
        await this.aria2.changeOption(entry.gid, {
          'max-download-limit': limit > 0 ? String(limit * 1024) : '0'
        })
      } catch {
        // Stale gid — the limit still applies on the next start.
      }
    }
    this.emitStatus(id)
    return true
  }

  /**
   * v1.6: per-task connection tuner. n = aria2 split for this
   * download (1–32; max-connection-per-server follows, capped at
   * aria2's 16). 0 = auto (Smart Download class / Settings value).
   * Persisted; an active aria2 download picks it up live via
   * changeOption — aria2 opens the extra connections as new pieces
   * are needed, so the gain ramps rather than jumping.
   */
  async setDownloadConnections(id: string, n: number): Promise<boolean> {
    const d = this.downloads.get(id)
    if (!d) return false
    const value = Number.isFinite(n) ? Math.max(0, Math.min(32, Math.floor(n))) : 0
    d.connectionsOverride = value
    this.db.updateDownload(id, { connectionsOverride: value })
    const entry = this.active.get(id)
    if (entry?.gid && this.aria2?.isReady()) {
      const s = this.settings.get()
      const effective =
        value > 0 ? value : s.smartDownload ? this.adaptive.connections() : s.connectionsPerDownload
      try {
        await this.aria2.changeOption(entry.gid, {
          'max-connection-per-server': String(Math.min(16, effective)),
          split: String(effective)
        })
      } catch {
        // Stale gid — the value still applies on the next start.
      }
    }
    this.emitStatus(id)
    return true
  }

  /**
   * v1.6: resolve a name conflict — the user's overwrite / rename /
   * skip choice from the conflict dialog. applyToAll applies the
   * same choice to every other conflicted row (overwrite falls back
   * to rename for rows whose path a live download owns).
   * Returns how many rows were resolved.
   */
  async resolveNameConflict(
    id: string,
    choice: NameConflictChoice,
    applyToAll = false
  ): Promise<{ ok: boolean; resolved: number; error?: string }> {
    const targets = applyToAll
      ? [...this.downloads.values()].filter((d) => d.nameConflict)
      : [this.downloads.get(id)].filter((d): d is DownloadInfo => !!d && d.nameConflict)
    if (targets.length === 0) return { ok: false, resolved: 0, error: 'not-found' }
    let resolved = 0
    for (const d of targets) {
      const ok = await this.applyConflictChoice(d, choice, applyToAll)
      if (ok) resolved++
    }
    void this.pump()
    return { ok: resolved > 0, resolved }
  }

  private async applyConflictChoice(
    d: DownloadInfo,
    choice: NameConflictChoice,
    fromApplyAll: boolean
  ): Promise<boolean> {
    this.refreshConflictInfo(d)
    if (choice === 'skip') {
      // Remove the new row only — the existing file is untouched.
      await this.remove(d.id, false)
      return true
    }
    if (choice === 'overwrite') {
      if (d.conflictOwnedLive) {
        // A live download owns this path. A direct choice is refused;
        // apply-to-all falls back to rename so the batch still moves.
        if (!fromApplyAll) return false
        return this.applyConflictChoice(d, 'rename', fromApplyAll)
      }
      // Delete the existing file + engine leftovers, then start clean.
      this.deletePartialFiles(d)
      try {
        if (existsSync(d.savePath)) unlinkSync(d.savePath)
      } catch {
        return false
      }
      d.nameConflict = false
      d.conflictExistingSize = null
      d.conflictExistingAt = null
      d.conflictOwnedLive = false
      d.doneBytes = 0
      d.sha256 = null
      d.sha256CheckedAt = null
      this.db.updateDownload(d.id, {
        nameConflict: false,
        doneBytes: 0,
        sha256: null,
        sha256CheckedAt: null
      })
      this.emitStatus(d.id)
      return true
    }
    // rename: first free "name (1)" path, queue- and disk-aware.
    const dir = dirname(d.savePath)
    const next = this.resolveUniqueSavePath(dir, d.filename)
    d.savePath = next
    d.filename = basename(next)
    d.nameConflict = false
    d.conflictExistingSize = null
    d.conflictExistingAt = null
    d.conflictOwnedLive = false
    this.db.updateDownload(d.id, {
      nameConflict: false,
      savePath: d.savePath,
      filename: d.filename
    })
    this.emitStatus(d.id)
    return true
  }

  /**
   * v1.6: relink — point a failed/paused plain-file download at a
   * fresh URL and resume from its partial. The new link is probed
   * first: an exact size match resumes silently; a mismatch returns
   * 'relink-mismatch' and only proceeds when the user confirms a
   * restart (force), which deletes the partial. aria2 resumes via
   * the existing .aria2 control file next to the partial (the same
   * mechanism pause/resume already relies on).
   */
  async relink(id: string, newUrl: string, opts?: { force?: boolean }): Promise<RelinkResult> {
    const d = this.downloads.get(id)
    if (!d) return { ok: false, error: 'not-found' }
    if (d.engine !== 'aria2' || isTorrentUrl(d.url) || this.aria2 === null) {
      return { ok: false, error: 'unsupported' }
    }
    if (!['failed', 'paused', 'downloading', 'queued'].includes(d.status)) {
      return { ok: false, error: 'unsupported' }
    }
    const uw = await unwrapUrl(newUrl.trim(), (u, init) => fetch(u, init))
    const target = uw.url
    let parsed: URL
    try {
      parsed = new URL(target)
    } catch {
      return { ok: false, error: 'invalid-url' }
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, error: 'invalid-url' }
    }
    const probe = await probeRelinkTarget(target, (u, init) => fetch(u, init))
    if (!probe.ok) {
      return {
        ok: false,
        error: 'relink-unreachable',
        probedSize: probe.size,
        currentSize: d.totalBytes > 0 ? d.totalBytes : null,
        probedName: probe.filename
      }
    }
    const assessment = assessRelink({
      probedSize: probe.size,
      probedName: probe.filename,
      acceptRanges: probe.acceptRanges,
      currentSize: d.totalBytes > 0 ? d.totalBytes : null,
      currentName: d.filename,
      doneBytes: d.doneBytes
    })
    if (assessment.verdict === 'mismatch' && !opts?.force) {
      return {
        ok: false,
        error: 'relink-mismatch',
        verdict: assessment.verdict,
        probedSize: assessment.probedSize,
        currentSize: assessment.currentSize,
        probedName: probe.filename
      }
    }
    // Stop the current engine job cleanly; the partial + control file
    // stay on disk for the resume.
    const entry = this.active.get(id)
    if (entry?.gid && this.aria2.isReady()) {
      try {
        await this.aria2.remove(entry.gid)
      } catch {
        // Stale gid — local state still wins.
      }
    }
    this.active.delete(id)
    const restart = assessment.verdict === 'mismatch' && opts?.force === true
    if (restart) {
      this.deletePartialFiles(d)
      d.doneBytes = 0
      d.pieceBitfield = null
      d.numPieces = 0
    }
    const resumed = !restart && d.doneBytes > 0 && existsSync(d.savePath)
    d.url = probe.finalUrl || target
    d.site = parsed.hostname
    // v1.8: the new link may route differently (local vs metered).
    d.isLocal = this.computeIsLocal(d.url)
    if (probe.size !== null && probe.size > 0) d.totalBytes = probe.size
    d.status = 'queued'
    d.errorCode = null
    d.errorMessage = null
    d.speedBps = 0
    d.etaSeconds = null
    this.retryCount.set(id, 0)
    d.retryCount = 0
    this.db.updateDownload(id, {
      url: d.url,
      site: d.site,
      isLocal: d.isLocal,
      status: 'queued',
      totalBytes: d.totalBytes,
      doneBytes: d.doneBytes,
      errorCode: null,
      errorMessage: null
    })
    logMain(
      'info',
      `relink ${d.filename}: verdict=${assessment.verdict} resumed=${resumed} restart=${restart} -> ${d.url}`
    )
    this.emitStatus(id)
    this.emitToast({ key: 'toast.relinked', params: { filename: d.filename } })
    void this.pump()
    return {
      ok: true,
      verdict: assessment.verdict,
      probedSize: assessment.probedSize,
      currentSize: assessment.currentSize,
      probedName: probe.filename,
      resumed
    }
  }

  /**
   * Phase 7: queue several plain-file URLs (site grabber). Each one goes
   * through the normal add() — HEAD, dedup, aria2 routing. Returns how
   * many were queued (a duplicate URL counts as added via its existing
   * row) and how many failed.
   */
  /**
   * v1.5: SHA-256 verification of a completed file (user-triggered from the
   * card/drawer). Persists the hash so the badge survives restarts; when the
   * user pastes an expected hash, reports whether it matches.
   */
  async verifyChecksum(id: string, expected?: string | null): Promise<FileChecksumResult> {
    const checkedAt = Date.now()
    const exp =
      typeof expected === 'string' && /^[0-9a-fA-F]{64}$/.test(expected.trim())
        ? expected.trim().toLowerCase()
        : null
    const d = this.downloads.get(id)
    if (!d)
      return {
        ok: false,
        sha256: null,
        expected: exp,
        matches: null,
        checkedAt,
        error: 'not-found'
      }
    if (d.status !== 'completed') {
      return {
        ok: false,
        sha256: null,
        expected: exp,
        matches: null,
        checkedAt,
        error: 'not-completed'
      }
    }
    if (!existsSync(d.savePath)) {
      return {
        ok: false,
        sha256: null,
        expected: exp,
        matches: null,
        checkedAt,
        error: 'file-missing'
      }
    }
    try {
      const sha = (await sha256File(d.savePath)).toLowerCase()
      d.sha256 = sha
      d.sha256CheckedAt = checkedAt
      this.db.updateDownload(id, { sha256: sha, sha256CheckedAt: checkedAt })
      return { ok: true, sha256: sha, expected: exp, matches: exp ? sha === exp : null, checkedAt }
    } catch {
      return {
        ok: false,
        sha256: null,
        expected: exp,
        matches: null,
        checkedAt,
        error: 'read-failed'
      }
    }
  }

  /**
   * v1.5: batch move-to-category. Always updates the persisted category;
   * with moveFile, completed/paused/queued rows also move their file (and
   * partials + aria2 control file) into the category folder. Active
   * downloads only change category - their file is never yanked mid-write.
   */
  async moveToCategory(
    ids: string[],
    category: string,
    moveFile: boolean
  ): Promise<{ updated: number; fileMoved: number; failed: number }> {
    const cat = validCategory(category)
    if (!cat) return { updated: 0, fileMoved: 0, failed: ids.length }
    const s = this.settings.get()
    const targetDir = organizeDir(s.downloadDir, cat, s.organizerFolders)
    let updated = 0
    let fileMoved = 0
    let failed = 0
    for (const id of [...new Set(ids)]) {
      const d = this.downloads.get(id)
      if (!d) {
        failed++
        continue
      }
      let pathChanged = false
      let moved = false
      if (moveFile && d.status !== 'downloading' && d.status !== 'processing') {
        try {
          const res = this.moveDownloadFiles(d, targetDir)
          pathChanged = res !== 'same'
          moved = res === 'moved'
        } catch {
          failed++
          continue
        }
      }
      d.category = cat as DownloadCategory
      this.db.updateDownload(id, {
        category: d.category,
        ...(pathChanged ? { savePath: d.savePath, filename: d.filename } : {})
      })
      updated++
      if (moved) fileMoved++
      this.emitStatus(id)
    }
    return { updated, fileMoved, failed }
  }

  /** Move a row's file + partials into targetDir. Returns what happened. */
  private moveDownloadFiles(d: DownloadInfo, targetDir: string): 'moved' | 'repathed' | 'same' {
    if (sameDir(dirname(d.savePath), targetDir)) return 'same'
    mkdirSync(targetDir, { recursive: true })
    const target = this.resolveUniqueSavePath(targetDir, d.filename)
    const targetBase = basename(target)
    const oldBase = basename(d.savePath)
    const oldStem = oldBase.replace(/\.[^.]*$/, '')
    const newStem = targetBase.replace(/\.[^.]*$/, '')
    const sources = [d.savePath, `${d.savePath}.aria2`, ...ytdlpPartFiles(d.savePath)].filter(
      (p, i, a) => a.indexOf(p) === i && existsSync(p)
    )
    const pairs: [string, string][] = []
    try {
      for (const src of sources) {
        const dest =
          src === d.savePath ? target : join(targetDir, basename(src).replace(oldStem, newStem))
        renameSync(src, dest)
        pairs.push([src, dest])
      }
    } catch (err) {
      for (const [src, dest] of pairs.reverse()) {
        try {
          renameSync(dest, src)
        } catch {
          // Best-effort rollback; the row keeps its old path either way.
        }
      }
      throw err
    }
    d.savePath = target
    d.filename = targetBase
    return sources.length > 0 ? 'moved' : 'repathed'
  }

  /** v1.5: a .torrent file dropped on the window (or picked in the dialog). */
  async addTorrentFile(path: string): Promise<{ ok: boolean; id?: string; error?: string }> {
    if (!path.toLowerCase().endsWith('.torrent') || !existsSync(path)) {
      return { ok: false, error: 'invalid-url' }
    }
    return this.add(pathToFileURL(path).href)
  }

  /**
   * v1.7: fetch torrent metadata, then either queue the row for the
   * file-selection dialog or (Settings: start immediately) select
   * every file and let the pump start it. Local .torrent files and
   * .torrent URLs are parsed directly; magnets go through aria2's
   * metadata-only download into a temp dir, and the saved .torrent
   * is parsed the same way.
   */
  async prepareTorrent(id: string): Promise<void> {
    const d = this.downloads.get(id)
    if (!d || this.shutDown) return
    d.status = 'fetching_info'
    d.errorCode = null
    d.errorMessage = null
    this.db.updateDownload(id, { status: 'fetching_info', errorCode: null, errorMessage: null })
    this.emitStatus(id)
    let meta: TorrentMetadata
    try {
      meta = await this.fetchTorrentMetadata(d)
    } catch (err) {
      if (this.shutDown) return
      this.fail(d, 'torrent-metadata', (err as Error).message)
      return
    }
    if (this.shutDown) return
    d.torrentFiles = meta.files
    d.totalBytes = meta.totalBytes
    d.title = meta.name
    const immediate = this.settings.get().torrentStartImmediately
    const sel = fullSelection(meta.files)
    d.torrentSelected = sel.selected
    d.torrentPriorities = sel.priorities
    d.torrentSelectionExpanded = sel.expanded
    d.torrentSelectionPending = !immediate
    d.status = 'queued'
    this.db.updateDownload(id, {
      status: 'queued',
      totalBytes: d.totalBytes,
      title: d.title,
      torrentSelectionPending: d.torrentSelectionPending,
      torrentFiles: JSON.stringify(d.torrentFiles),
      torrentSelection: torrentSelectionJson(d)
    })
    this.emitStatus(id)
    if (d.torrentSelectionPending) {
      this.emitToast({ key: 'toast.torrentSelect', params: { name: meta.name } })
    } else {
      void this.pump()
    }
  }

  private async fetchTorrentMetadata(d: DownloadInfo): Promise<TorrentMetadata> {
    if (d.url.startsWith('file:')) {
      return parseTorrentMetadata(readFileSync(fileURLToPath(d.url)))
    }
    if (d.url.startsWith('magnet:')) {
      return this.fetchMagnetMetadata(d)
    }
    // http(s) .torrent URL: fetch the file itself (capped — a real
    // .torrent is kilobytes; 20 MB is generous headroom).
    const res = await fetch(d.url, {
      headers: { 'User-Agent': 'DOVIRA/1.7' },
      signal: AbortSignal.timeout(30_000)
    })
    if (!res.ok) throw new Error(`torrent file fetch failed: HTTP ${res.status}`)
    const buf = new Uint8Array(await res.arrayBuffer())
    if (buf.length === 0 || buf.length > 20 * 1024 * 1024) {
      throw new Error('torrent file has an implausible size')
    }
    return parseTorrentMetadata(buf)
  }

  private async fetchMagnetMetadata(d: DownloadInfo): Promise<TorrentMetadata> {
    const aria2 = this.aria2
    if (!aria2) throw new Error('aria2 is not available on this platform')
    if (!aria2.isReady()) await aria2.start()
    const dir = join(tmpdir(), 'dovira-torrent-meta', d.id)
    mkdirSync(dir, { recursive: true })
    let gid: string | null = null
    try {
      gid = await aria2.addUri(d.url, {
        dir,
        'bt-metadata-only': 'true',
        'bt-save-metadata': 'true',
        'max-download-limit': '0'
      })
      const deadline = Date.now() + 120_000
      for (;;) {
        if (this.shutDown) throw new Error('shutting down')
        const st = await aria2.tellStatus(gid)
        if (st.status === 'complete') break
        if (st.status === 'error') throw new Error(st.errorMessage ?? 'metadata download failed')
        if (Date.now() > deadline) throw new Error('metadata download timed out')
        await new Promise((r) => setTimeout(r, 500))
      }
      const saved = readdirSync(dir).find((f) => f.toLowerCase().endsWith('.torrent'))
      if (!saved) throw new Error('aria2 did not save the torrent metadata')
      return parseTorrentMetadata(readFileSync(join(dir, saved)))
    } finally {
      if (gid) {
        try {
          await aria2.removeDownloadResult(gid)
        } catch {
          // Session cleanup is best-effort.
        }
      }
      try {
        rmSync(dir, { recursive: true, force: true })
      } catch {
        // Temp dir — a leftover is harmless.
      }
    }
  }

  /** v1.7: the selection dialog's confirm — persist and start. */
  async confirmTorrentSelection(
    id: string,
    selected: number[],
    priorities: Record<string, TorrentPriority>
  ): Promise<{ ok: boolean; error?: string }> {
    const d = this.downloads.get(id)
    if (!d || !isTorrentUrl(d.url)) return { ok: false, error: 'not-found' }
    const sel = normalizeSelection(d.torrentFiles, selected, priorities)
    if (sel.selected.length === 0) return { ok: false, error: 'empty-selection' }
    d.torrentSelected = sel.selected
    d.torrentPriorities = sel.priorities
    d.torrentSelectionExpanded = sel.expanded
    d.torrentSelectionPending = false
    d.totalBytes = selectedBytes(d.torrentFiles, sel.selected)
    d.status = 'queued'
    d.errorCode = null
    d.errorMessage = null
    this.db.updateDownload(id, {
      status: 'queued',
      totalBytes: d.totalBytes,
      errorCode: null,
      errorMessage: null,
      torrentSelectionPending: false,
      torrentSelection: torrentSelectionJson(d)
    })
    this.emitStatus(id)
    void this.pump()
    return { ok: true }
  }

  /** v1.7: the selection dialog's cancel — the row goes away. */
  async cancelTorrentSelection(id: string): Promise<boolean> {
    const d = this.downloads.get(id)
    if (!d || !d.torrentSelectionPending) return false
    return this.remove(id, false)
  }

  /** v1.7: re-open the selection dialog for a queued/paused/failed torrent. */
  async reopenTorrentSelection(id: string): Promise<boolean> {
    const d = this.downloads.get(id)
    if (!d || !isTorrentUrl(d.url) || d.torrentFiles.length === 0) return false
    if (!['queued', 'paused', 'failed'].includes(d.status)) return false
    d.torrentSelectionPending = true
    d.status = 'queued'
    d.errorCode = null
    d.errorMessage = null
    this.db.updateDownload(id, {
      status: 'queued',
      errorCode: null,
      errorMessage: null,
      torrentSelectionPending: true
    })
    this.emitStatus(id)
    return true
  }

  async addMany(urls: string[]): Promise<{ added: number; failed: number; ids: string[] }> {
    let added = 0
    let failed = 0
    const ids: string[] = []
    for (const url of urls) {
      const res = await this.add(url)
      if (res.ok && res.id) {
        added++
        ids.push(res.id)
      } else {
        failed++
      }
    }
    return { added, failed, ids }
  }

  list(): DownloadInfo[] {
    for (const d of this.downloads.values()) d.retryCount = this.retryCount.get(d.id) ?? 0
    return [...this.downloads.values()].sort((a, b) => b.createdAt - a.createdAt)
  }

  get(id: string): DownloadInfo | undefined {
    return this.downloads.get(id)
  }

  /**
   * True when a save path is already claimed by a download in the queue —
   * even one whose file doesn't exist on disk yet (queued). Windows paths
   * are case-insensitive, so the comparison is lowercased.
   */
  private isSavePathTaken(candidate: string): boolean {
    const lower = candidate.toLowerCase()
    for (const d of this.downloads.values()) {
      if (d.savePath.toLowerCase() === lower) return true
    }
    return false
  }

  /** Disk-free AND queue-free path for a new download (see isSavePathTaken). */
  private resolveUniqueSavePath(dir: string, filename: string): string {
    return resolveUniquePath(dir, filename, (c) => this.isSavePathTaken(c))
  }

  /**
   * v1.6: is `savePath` already occupied — by a file on disk or by
   * another download row? Returns the conflict facts the dialog
   * shows, or null when the path is free. `ownedLive` marks paths a
   * live download owns: overwriting those would corrupt the owner,
   * so the dialog disables overwrite for them.
   */
  private conflictFor(
    savePath: string,
    selfId?: string
  ): { size: number | null; at: number | null; ownedLive: boolean } | null {
    const lower = savePath.toLowerCase()
    let owner: DownloadInfo | undefined
    for (const d of this.downloads.values()) {
      if (d.id !== selfId && d.savePath.toLowerCase() === lower) {
        owner = d
        break
      }
    }
    let size: number | null = null
    let at: number | null = null
    let onDisk = false
    try {
      if (existsSync(savePath)) {
        const st = statSync(savePath)
        onDisk = st.isFile()
        if (onDisk) {
          size = st.size
          at = Math.round(st.mtimeMs)
        }
      }
    } catch {
      // Unreadable path — treat as free; aria2 will surface real errors.
    }
    if (!onDisk && !owner) return null
    if (size === null && owner) {
      size = owner.totalBytes > 0 ? owner.totalBytes : null
      at = owner.completedAt ?? owner.createdAt
    }
    const ownedLive =
      owner !== undefined &&
      ['queued', 'fetching_info', 'downloading', 'paused', 'processing'].includes(owner.status)
    return { size, at, ownedLive }
  }

  /** v1.6: recompute a conflicted row's dialog facts from live state. */
  private refreshConflictInfo(d: DownloadInfo): void {
    if (!d.nameConflict) return
    const c = this.conflictFor(d.savePath, d.id)
    d.conflictExistingSize = c?.size ?? null
    d.conflictExistingAt = c?.at ?? null
    d.conflictOwnedLive = c?.ownedLive ?? false
  }

  /**
   * v1.6: the save path a new download WANTS, plus its conflict
   * state. Unlike resolveUniqueSavePath this never silently renames:
   * a taken path creates the row in the conflict queue and the user
   * chooses overwrite / rename / skip in the dialog.
   */
  private resolveSavePathWithConflict(
    dir: string,
    filename: string
  ): {
    savePath: string
    conflict: { size: number | null; at: number | null; ownedLive: boolean } | null
  } {
    const savePath = resolveDownloadPath(dir, filename)
    return { savePath, conflict: this.conflictFor(savePath) }
  }

  /**
   * Route a pasted link: plain-file extension → aria2 info (HEAD);
   * video site or anything else → yt-dlp info; on yt-dlp failure, a HEAD
   * request decides whether it is a plain file after all (§2).
   */
  async fetchInfo(
    url: string,
    netOverride?: {
      cookiesFile?: string | null
      userAgent?: string | null
      referer?: string | null
    },
    opts?: { force?: boolean }
  ): Promise<FetchInfoResult> {
    const trimmed = url.trim()
    // Phase 4: magnet links never touch yt-dlp.
    if (trimmed.startsWith('magnet:')) {
      return { ok: true, torrent: { name: magnetName(trimmed) } }
    }
    // v1.6: unwrap redirect wrappers / shorteners / base64 schemes so
    // every engine sees the real target. The dialog shows the
    // unwrapped link via unwrappedFrom.
    const uw = await unwrapUrl(trimmed, (u, init) => fetch(u, init))
    const effective = uw.url
    const withUw = (r: FetchInfoResult): FetchInfoResult =>
      uw.unwrapped ? { ...r, unwrappedFrom: trimmed } : r
    let parsed: URL
    try {
      parsed = new URL(effective)
    } catch {
      return { ok: false, error: 'invalid-url' }
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, error: 'unsupported-url' }
    }
    // Phase 4: a .torrent file URL is a torrent, not a video.
    // v1.7: parse its metadata best-effort so the dialog can show the
    // real name, file count, and total size before the download starts.
    if (isTorrentUrl(effective)) {
      try {
        const res = await fetch(effective, {
          headers: { 'User-Agent': 'DOVIRA/1.7' },
          signal: AbortSignal.timeout(15_000)
        })
        if (res.ok) {
          const buf = new Uint8Array(await res.arrayBuffer())
          if (buf.length > 0 && buf.length <= 20 * 1024 * 1024) {
            const meta = parseTorrentMetadata(buf)
            return withUw({
              ok: true,
              torrent: {
                name: meta.name,
                totalBytes: meta.totalBytes,
                fileCount: meta.files.length
              }
            })
          }
        }
      } catch {
        // Fall through to the filename-only answer.
      }
      return withUw({ ok: true, torrent: { name: filenameFromUrl(effective) } })
    }
    // Issue #1: reuse a fresh cached result for the same URL + net
    // override; `force` (the dialog's Retry button, issue #8) bypasses
    // the cache. Only successful results are cached — failures always
    // re-fetch, so a transient error never sticks for 5 minutes.
    // The key uses a hash of the cookies file's CONTENT, never its
    // path: the Local API writes a fresh random-named temp file per
    // extension send, so keying on the path made the cache never hit
    // for extension sends (two ~10 s fetches 17 s apart, 2026-11-24).
    const cacheKey = FetchInfoCache.key(effective, {
      cookiesHash: cookiesFileHash(netOverride?.cookiesFile),
      userAgent: netOverride?.userAgent ?? null,
      referer: netOverride?.referer ?? null
    })
    if (!opts?.force) {
      const hit = this.fetchInfoCache.get(cacheKey)
      if (hit) return hit
    }
    const cacheOk = (r: FetchInfoResult): FetchInfoResult => {
      if (r.ok) this.fetchInfoCache.set(cacheKey, r)
      return r
    }
    // Phase 4: playlist/channel — flat fetch first; on failure fall back
    // to the single-video fetch below (a channel URL that isn't a playlist
    // still resolves — or errors honestly — as one video).
    if (looksLikePlaylist(effective) && this.ytdlp) {
      try {
        const playlist = await this.ytdlp.fetchPlaylist(effective)
        if (playlist.entries.length > 0) return cacheOk(withUw({ ok: true, playlist }))
        // Empty playlist — fall through to the single-video fetch.
      } catch (err) {
        // Fall through to the single-video fetch below — but log it: a
        // slow/failed playlist fetch used to be invisible (v0.6.0).
        logMain(
          'warn',
          `fetchInfo playlist-first failed, falling back to single video: ${trimmed} — ${err instanceof Error ? err.message : String(err)}`
        )
      }
    }
    const ext = parsed.pathname.split('.').pop()?.toLowerCase() ?? ''
    if (FILE_EXTS.has(ext)) {
      const pf = await this.headPlainFile(effective)
      if (pf) return cacheOk(withUw({ ok: true, plainFile: pf }))
      // HEAD failed (some servers refuse it) — still a plain file by
      // extension; the dialog shows it with unknown size.
      return cacheOk(
        withUw({
          ok: true,
          plainFile: {
            url: effective,
            filename: filenameFromUrl(effective),
            size: null,
            contentType: null
          }
        })
      )
    }
    if (this.ytdlp) {
      try {
        const info = await this.ytdlp.fetchInfo(effective, netOverride)
        // v1.8: yt-dlp's generic extractor "succeeds" on direct-file
        // URLs with zero formats and no size — that is a plain file,
        // not media. Route it to the plain-file probe so the dialog
        // (and the AI rule's size judging) sees the real size/kind.
        if (info && Array.isArray(info.formats) && info.formats.length === 0) {
          const pf = await this.headPlainFile(effective)
          if (pf) return cacheOk(withUw({ ok: true, plainFile: pf }))
        }
        return cacheOk(withUw({ ok: true, info }))
      } catch (err) {
        const code = err instanceof YtDlpError ? err.code : 'unknown'
        const detail = err instanceof Error ? err.message : String(err)
        logMain(
          'error',
          `fetchInfo failed: ${url.trim()} code=${code} detail=${detail.slice(0, 300)}`
        )
        if (
          code === 'unsupported' ||
          code === 'unknown' ||
          code === 'not-found' ||
          code === 'gone'
        ) {
          const pf = await this.headPlainFile(effective)
          if (pf) return cacheOk(withUw({ ok: true, plainFile: pf }))
        }
        return withUw({ ok: false, error: code, errorDetail: detail.slice(0, 300) || undefined })
      }
    }
    const pf = await this.headPlainFile(effective)
    if (pf) return cacheOk(withUw({ ok: true, plainFile: pf }))
    return withUw({ ok: false, error: 'engine-missing' })
  }

  private async headPlainFile(url: string): Promise<PlainFileInfo | null> {
    try {
      const head = await fetch(url, {
        method: 'HEAD',
        redirect: 'follow',
        signal: AbortSignal.timeout(10_000)
      })
      const contentType = head.headers.get('content-type') ?? ''
      if (contentType.startsWith('text/html')) return null
      const filename = filenameFromUrl(url, head.headers.get('content-disposition'))
      const len = Number(head.headers.get('content-length') ?? 0)
      return {
        url,
        filename,
        size: Number.isFinite(len) && len > 0 ? len : null,
        contentType: contentType || null
      }
    } catch {
      return null
    }
  }

  async add(
    url: string,
    saveDir?: string,
    opts?: {
      skipDuplicateCheck?: boolean
      mirrors?: string[]
      category?: string | null
      /** v1.8: explicit filename (RPC `out` option). */
      filename?: string
      /** v1.8: per-download connections (RPC split option). */
      connections?: number
      /** v1.9: fetch from this paired LAN peer instead of the internet. */
      lanPeerId?: string
      lanPeerName?: string
      /** v1.9: expected SHA-256 (LAN verify + post-download check). */
      lanHash?: string
      /** v1.9: expected size from the LAN offer (single-file fetch). */
      lanSize?: number
      /** v1.9: per-file LAN fetch plan (torrent with full LAN coverage). */
      lanFiles?: LanFetchFile[]
    }
  ): Promise<{ ok: boolean; id?: string; error?: string }> {
    // v1.6: unwrap wrappers/shorteners/base64 schemes first — the
    // stored URL (and everything downstream) is the real target.
    url = (await unwrapUrl(url.trim(), (u, init) => fetch(u, init))).url
    let parsed: URL
    try {
      parsed = new URL(url.trim())
    } catch {
      return { ok: false, error: 'invalid-url' }
    }
    // Phase 4: magnet: links are accepted (routed to aria2 as torrents).
    // v1.5: a dropped local .torrent file arrives as a file: URL.
    const isLocalTorrent =
      parsed.protocol === 'file:' && parsed.pathname.toLowerCase().endsWith('.torrent')
    if (
      parsed.protocol !== 'http:' &&
      parsed.protocol !== 'https:' &&
      parsed.protocol !== 'magnet:' &&
      !isLocalTorrent
    ) {
      return { ok: false, error: 'unsupported-url' }
    }
    const s = this.settings.get()
    let dir = saveDir ?? s.downloadDir
    const free = diskFreeBytes(dir)
    if (free !== null && free < MIN_FREE_BYTES) return { ok: false, error: 'no-space' }

    // Same URL already live? Resume that one instead of duplicating it.
    for (const d of this.downloads.values()) {
      if (d.url === url && ['queued', 'downloading', 'paused', 'failed'].includes(d.status)) {
        if (d.status === 'paused' || d.status === 'failed') void this.resume(d.id)
        return { ok: true, id: d.id }
      }
    }

    // Best-effort HEAD: filename from Content-Disposition + total size.
    // Phase 4: no HEAD fetch for magnets (HEAD on a magnet is meaningless);
    // the name comes from the magnet's dn= param instead.
    const isMagnet = parsed.protocol === 'magnet:'
    let filename = isMagnet
      ? magnetName(url.trim())
      : isLocalTorrent
        ? basename(fileURLToPath(parsed))
        : filenameFromUrl(url)
    let totalBytes = 0
    if (!isMagnet && !isLocalTorrent) {
      try {
        const head = await fetch(url, {
          method: 'HEAD',
          redirect: 'follow',
          signal: AbortSignal.timeout(10_000)
        })
        const fromCd = filenameFromUrl(url, head.headers.get('content-disposition'))
        if (fromCd !== 'download') filename = fromCd
        const len = Number(head.headers.get('content-length') ?? 0)
        if (Number.isFinite(len) && len > 0) totalBytes = len
      } catch {
        // Some servers refuse HEAD — aria2 will report the size shortly.
      }
    }
    if (totalBytes > 0 && free !== null && free < totalBytes) {
      return { ok: false, error: 'no-space' }
    }

    filename = sanitizeFilename(filename)
    // Phase 7 (v1.0): Smart features — smart filename, organizer folder,
    // duplicate check. Each guarded by its own Settings switch. The
    // organizer only applies when no explicit folder was passed (a folder
    // the user picked — or the dialog already organized — is respected).
    if (s.smartNaming) {
      filename = suggestName({
        filename,
        title: null,
        height: null,
        uploader: null,
        template: s.nameTemplate
      })
    }
    // v1.5: an explicit category (batch draft card) wins and routes the
    // folder; otherwise the organizer rules decide (and report back).
    let category: Category =
      validCategory(opts?.category) ??
      categorize({ filename, kind: 'file', site: parsed.hostname, overrides: s.organizerOverrides })
    if (validCategory(opts?.category)) {
      dir = organizeDir(s.downloadDir, category, s.organizerFolders)
    } else if (s.smartOrganizer && !saveDir) {
      const organized = await this.organizeSaveDir(dir, filename, {
        kind: 'file',
        site: parsed.hostname,
        duration: null,
        ytCategory: null,
        title: null
      })
      dir = organized.dir
      category = organized.category
    }
    // v1.8: an explicit filename (RPC `out`) wins over the derived one.
    if (opts?.filename) filename = sanitizeFilename(opts.filename)
    // Issue #2: the duplicate panel's Re-download / Keep both pass
    // skipDuplicateCheck through (videos already had it via addWithOptions).
    if (s.smartDuplicates && !opts?.skipDuplicateCheck) {
      const dup = this.checkDuplicate({
        url: url.trim(),
        filename,
        saveDir: dir,
        totalBytes: totalBytes > 0 ? totalBytes : null,
        remoteId: null,
        formatId: null,
        // v1.6: kind-aware — a completed video row must not block a
        // same-URL file/audio download (and vice versa).
        kind: kindFromCategory(filename)
      })
      if (dup.duplicate) {
        this.emitToast({ key: 'toast.duplicateSkipped' })
        return { ok: false, error: 'duplicate', id: dup.existingId }
      }
    }
    // Issue #1: a download started for this URL — drop its cached info.
    this.fetchInfoCache.deleteForUrl(url.trim())
    mkdirSync(dir, { recursive: true })
    // v1.6: a taken path enters the conflict queue instead of being
    // silently renamed to "name (1)".
    const { savePath, conflict } = this.resolveSavePathWithConflict(dir, filename)
    const id = randomUUID()
    const now = Date.now()
    const info: DownloadInfo = {
      id,
      url,
      title: null,
      filename: basename(savePath),
      savePath,
      kind: kindFromCategory(filename),
      formatLabel: null,
      status: 'queued',
      totalBytes,
      doneBytes: 0,
      speedBps: 0,
      etaSeconds: null,
      errorCode: null,
      errorMessage: null,
      thumbnailUrl: null,
      site: parsed.hostname,
      createdAt: now,
      startedAt: null,
      completedAt: null,
      engine: 'aria2',
      formatId: null,
      formatString: null,
      ytdlpState: null,
      sortOrder: now,
      speedLimitKBps: 0,
      pinned: false,
      category: category as DownloadCategory,
      sha256: null,
      sha256CheckedAt: null,
      ...freshResilience(),
      nameConflict: conflict !== null,
      conflictExistingSize: conflict?.size ?? null,
      conflictExistingAt: conflict?.at ?? null,
      conflictOwnedLive: conflict?.ownedLive ?? false,
      ...freshEngineDetail(),
      ...freshTorrent(),
      ...freshSignature(),
      ...freshLan(),
      ...freshStudy()
    }
    info.isLocal = this.computeIsLocal(info.url)
    // v1.9: LAN fetch source (dialog chip). A LAN row is a local
    // route by definition — the budget exemption applies.
    if (opts?.lanHash && /^[0-9a-f]{64}$/.test(opts.lanHash)) info.lanHash = opts.lanHash
    if (opts?.lanPeerId && info.lanHash && !isTorrentUrl(url)) {
      info.lanPeerId = opts.lanPeerId
      info.lanPeerName = opts.lanPeerName ?? null
      info.isLocal = true
      if (opts.lanSize && opts.lanSize > 0) info.totalBytes = opts.lanSize
    }
    // v1.9: torrent with full LAN coverage — the fetch plan rides along;
    // startDownload runs it after metadata confirms the selection.
    if (opts?.lanPeerId && isTorrentUrl(url) && opts.lanFiles && opts.lanFiles.length > 0) {
      info.lanPeerId = opts.lanPeerId
      info.lanPeerName = opts.lanPeerName ?? null
      info.lanFiles = opts.lanFiles
      info.isLocal = true
    }
    this.db.insertDownload({
      id: info.id,
      url: info.url,
      filename: info.filename,
      savePath: info.savePath,
      kind: info.kind,
      status: 'queued',
      totalBytes,
      doneBytes: 0,
      category: info.category,
      site: info.site,
      createdAt: info.createdAt,
      sortOrder: info.sortOrder,
      engine: 'aria2',
      nameConflict: info.nameConflict,
      isLocal: info.isLocal,
      lanPeerId: info.lanPeerId,
      lanPeerName: info.lanPeerName,
      lanHash: info.lanHash,
      lanFiles: info.lanFiles.length > 0 ? JSON.stringify(info.lanFiles) : null,
      torrentInfoHash: info.torrentInfoHash
    })
    this.downloads.set(id, info)
    // Next-level: mirrors ride along to startDownload (aria2.addUris).
    if (opts?.mirrors && opts.mirrors.length > 0) {
      this.extMirrorUrls.set(id, opts.mirrors)
    }
    // v1.8: RPC split/max-connection-per-server -> per-task tuner.
    if (opts?.connections && opts.connections > 0) {
      info.connectionsOverride = Math.min(32, opts.connections)
      this.db.updateDownload(id, { connectionsOverride: info.connectionsOverride })
    }
    this.emitStatus(id)
    if (conflict) this.emitToast({ key: 'toast.nameConflict', params: { filename: info.filename } })
    // v1.7: torrents fetch metadata first — the row waits in
    // fetching_info, then either opens the selection dialog or starts.
    if (isTorrentUrl(url)) {
      info.status = 'fetching_info'
      this.db.updateDownload(id, { status: 'fetching_info' })
      this.emitStatus(id)
      void this.prepareTorrent(id)
    } else {
      void this.pump()
    }
    return { ok: true, id }
  }

  /** Video/audio download with the dialog's chosen format (yt-dlp engine). */
  async addWithOptions(opts: AddOptions): Promise<{
    ok: boolean
    id?: string
    error?: string
    errorDetail?: string
  }> {
    // v1.6: unwrap wrappers/shorteners — the stored URL is the target.
    opts = { ...opts, url: (await unwrapUrl(opts.url.trim(), (u, init) => fetch(u, init))).url }
    let parsed: URL
    try {
      parsed = new URL(opts.url.trim())
    } catch {
      return { ok: false, error: 'invalid-url' }
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, error: 'unsupported-url' }
    }
    if (!opts.formatString || !opts.savePath || !opts.filename) {
      return { ok: false, error: 'invalid-url' }
    }
    if (!this.ytdlp) return { ok: false, error: 'engine-missing' }
    const s = this.settings.get()
    const free = diskFreeBytes(s.downloadDir)
    if (free !== null && free < MIN_FREE_BYTES) return { ok: false, error: 'no-space' }

    for (const d of this.downloads.values()) {
      if (d.url === opts.url && ['queued', 'downloading', 'paused', 'failed'].includes(d.status)) {
        if (d.status === 'paused' || d.status === 'failed') void this.resume(d.id)
        return { ok: true, id: d.id }
      }
    }

    let filename = sanitizeFilename(opts.filename)
    // Phase 7: Smart filename — the Add dialog already previews this exact
    // result and passes the final name; main re-applies it only for
    // callers that did not (browser extension). applySmartName=false means
    // "the caller already decided the name".
    if (s.smartNaming && opts.applySmartName !== false) {
      filename = suggestName({
        filename,
        title: opts.title ?? null,
        height: opts.height ?? null,
        uploader: opts.uploader ?? null,
        template: s.nameTemplate
      })
    }
    let dir = dirname(opts.savePath)
    // Phase 7: organizer — only when the path is still the bare download
    // dir (the dialog already organized its own path; a folder the user
    // picked by hand is respected).
    let category: Category =
      validCategory(opts.category) ??
      categorize({
        filename,
        kind: opts.kind,
        site: parsed.hostname,
        overrides: s.organizerOverrides
      })
    if (validCategory(opts.category)) {
      dir = organizeDir(s.downloadDir, category, s.organizerFolders)
    } else if (s.smartOrganizer && sameDir(dir, s.downloadDir)) {
      const organized = await this.organizeSaveDir(dir, filename, {
        kind: opts.kind,
        site: parsed.hostname,
        duration: null,
        ytCategory: null,
        title: opts.title ?? null
      })
      dir = organized.dir
      category = organized.category
    }
    // Phase 7: duplicate safety net (the dialog pre-checks; this catches
    // races and extension adds). Re-download / Keep both pass
    // skipDuplicateCheck. The size is the one the dialog's pre-check
    // used (opts.totalBytes, from the format rows) — passing null here
    // used to make the disk check match by NAME ALONE, so a same-named
    // file with a different size (a different encode) was refused as
    // a duplicate even though the pre-check had correctly cleared it,
    // and the submit died with a bare "already downloaded" error and
    // no panel (found live 2026-11-24: Big Buck Bunny [1080p], 120 MB
    // vs 101 MB on disk). Without a size, null keeps the old name-only
    // behaviour.
    if (s.smartDuplicates && !opts.skipDuplicateCheck) {
      const dup = this.checkDuplicate({
        url: opts.url.trim(),
        filename,
        saveDir: dir,
        totalBytes: opts.totalBytes ?? null,
        remoteId: opts.videoId && opts.extractor ? `${opts.extractor}:${opts.videoId}` : null,
        formatId: opts.formatId ?? null,
        // v1.6: kind-aware duplicate check (video ≠ audio ≠ other format).
        kind: opts.kind
      })
      if (dup.duplicate) {
        this.emitToast({ key: 'toast.duplicateSkipped' })
        return { ok: false, error: 'duplicate', errorDetail: dup.existingId }
      }
    }
    // Issue #1: a download started for this URL — drop its cached info.
    this.fetchInfoCache.deleteForUrl(opts.url.trim())
    mkdirSync(dir, { recursive: true })
    // v1.6: a taken path enters the conflict queue (no silent rename).
    const { savePath, conflict } = this.resolveSavePathWithConflict(dir, filename)
    const id = randomUUID()
    const now = Date.now()
    const state: YtDlpState = {
      subtitles: opts.subtitles,
      subLang: opts.subLang,
      embedThumbnail: opts.embedThumbnail,
      audioBitrate: opts.kind === 'audio' ? opts.qualityLabel.replace(/[^0-9]/g, '') : undefined,
      container: opts.kind === 'video' ? 'mp4' : undefined,
      clipStart: opts.clipStart ?? null,
      clipEnd: opts.clipEnd ?? null,
      embedMetadata: opts.embedMetadata ?? false,
      subMode: opts.subMode ?? 'embed',
      autoSubs: opts.autoSubs ?? false,
      thumbnailOnly: opts.thumbnailOnly ?? false,
      useArchive: opts.useArchive ?? false,
      extCookiesFile: opts.extCookiesFile ?? null,
      userAgent: opts.userAgent ?? null,
      referer: opts.referer ?? null
    }
    const info: DownloadInfo = {
      id,
      url: opts.url,
      title: opts.title ?? null,
      filename: basename(savePath),
      savePath,
      kind: opts.kind,
      formatLabel: opts.qualityLabel,
      status: 'queued',
      totalBytes: 0,
      doneBytes: 0,
      speedBps: 0,
      etaSeconds: null,
      errorCode: null,
      errorMessage: null,
      thumbnailUrl: opts.thumbnailUrl ?? null,
      site: parsed.hostname,
      createdAt: now,
      startedAt: null,
      completedAt: null,
      engine: 'ytdlp',
      formatId: opts.formatId,
      formatString: opts.formatString,
      ytdlpState: JSON.stringify(state),
      sortOrder: now,
      speedLimitKBps: 0,
      pinned: false,
      category: category as DownloadCategory,
      sha256: null,
      sha256CheckedAt: null,
      ...freshResilience(),
      nameConflict: conflict !== null,
      conflictExistingSize: conflict?.size ?? null,
      conflictExistingAt: conflict?.at ?? null,
      conflictOwnedLive: conflict?.ownedLive ?? false,
      ...freshEngineDetail(),
      ...freshTorrent(),
      ...freshSignature(),
      ...freshLan(),
      ...freshStudy()
    }
    info.isLocal = this.computeIsLocal(info.url)
    // v2.0: Study-pack course membership (course adds only).
    info.courseId = opts.courseId ?? null
    info.courseModule = opts.courseModule ?? null
    info.courseIndex = opts.courseIndex ?? null
    this.db.insertDownload({
      id: info.id,
      url: info.url,
      title: info.title,
      filename: info.filename,
      savePath: info.savePath,
      kind: info.kind,
      formatLabel: info.formatLabel,
      category: info.category,
      status: 'queued',
      totalBytes: 0,
      doneBytes: 0,
      thumbnailUrl: info.thumbnailUrl,
      site: info.site,
      createdAt: info.createdAt,
      sortOrder: info.sortOrder,
      engine: 'ytdlp',
      nameConflict: info.nameConflict,
      isLocal: info.isLocal,
      courseId: info.courseId,
      courseModule: info.courseModule,
      courseIndex: info.courseIndex,
      // Phase 7: remote_id = "<extractor>:<videoId>" (duplicate detection).
      remoteId: opts.videoId && opts.extractor ? `${opts.extractor}:${opts.videoId}` : null,
      formatId: opts.formatId,
      formatString: opts.formatString,
      ytdlpState: info.ytdlpState
    })
    this.downloads.set(id, info)
    this.emitStatus(id)
    if (conflict) this.emitToast({ key: 'toast.nameConflict', params: { filename: info.filename } })
    void this.pump()
    return { ok: true, id }
  }

  /**
   * Phase 4: download only the video's thumbnail (.jpg) — one quick call,
   * no progress events, no resume (a thumbnail fetch is one quick call).
   * The row completes through the normal pump/startYtDlp path on exit 0 +
   * the .jpg existing.
   */
  async addThumbnailOnly(
    url: string,
    saveDir?: string
  ): Promise<{ ok: boolean; id?: string; error?: string }> {
    // v1.6: unwrap wrappers/shorteners first.
    url = (await unwrapUrl(url.trim(), (u, init) => fetch(u, init))).url
    let parsed: URL
    try {
      parsed = new URL(url.trim())
    } catch {
      return { ok: false, error: 'invalid-url' }
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, error: 'unsupported-url' }
    }
    if (!this.ytdlp) return { ok: false, error: 'engine-missing' }
    const s = this.settings.get()
    const free = diskFreeBytes(s.downloadDir)
    if (free !== null && free < MIN_FREE_BYTES) return { ok: false, error: 'no-space' }

    for (const d of this.downloads.values()) {
      if (d.url === url && ['queued', 'downloading', 'paused', 'failed'].includes(d.status)) {
        if (d.status === 'paused' || d.status === 'failed') void this.resume(d.id)
        return { ok: true, id: d.id }
      }
    }

    let title: string
    try {
      title = (await this.ytdlp.fetchInfo(url.trim())).title
    } catch (err) {
      return { ok: false, error: err instanceof YtDlpError ? err.code : 'unknown' }
    }

    const dir = saveDir ?? s.downloadDir
    // Issue #1: a download started for this URL — drop its cached info.
    this.fetchInfoCache.deleteForUrl(url.trim())
    mkdirSync(dir, { recursive: true })
    const filename = sanitizeFilename(title) + '.jpg'
    // v1.6: conflict queue instead of a silent rename, like the rest.
    const { savePath, conflict } = this.resolveSavePathWithConflict(dir, filename)
    const id = randomUUID()
    const now = Date.now()
    const state: YtDlpState = { thumbnailOnly: true, container: 'mp4' }
    const info: DownloadInfo = {
      id,
      url: url.trim(),
      title,
      filename: basename(savePath),
      savePath,
      kind: 'video',
      formatLabel: 'thumbnail',
      status: 'queued',
      totalBytes: 0,
      doneBytes: 0,
      speedBps: 0,
      etaSeconds: null,
      errorCode: null,
      errorMessage: null,
      thumbnailUrl: null,
      site: parsed.hostname,
      createdAt: now,
      startedAt: null,
      completedAt: null,
      engine: 'ytdlp',
      formatId: null,
      formatString: null,
      ytdlpState: JSON.stringify(state),
      sortOrder: now,
      speedLimitKBps: 0,
      pinned: false,
      category: 'Images' as DownloadCategory,
      sha256: null,
      sha256CheckedAt: null,
      ...freshResilience(),
      nameConflict: conflict !== null,
      conflictExistingSize: conflict?.size ?? null,
      conflictExistingAt: conflict?.at ?? null,
      conflictOwnedLive: conflict?.ownedLive ?? false,
      ...freshEngineDetail(),
      ...freshTorrent(),
      ...freshSignature(),
      ...freshLan(),
      ...freshStudy()
    }
    info.isLocal = this.computeIsLocal(info.url)
    this.db.insertDownload({
      id: info.id,
      url: info.url,
      title: info.title,
      filename: info.filename,
      savePath: info.savePath,
      kind: info.kind,
      formatLabel: info.formatLabel,
      category: info.category,
      status: 'queued',
      totalBytes: 0,
      doneBytes: 0,
      site: info.site,
      createdAt: info.createdAt,
      sortOrder: info.sortOrder,
      engine: 'ytdlp',
      nameConflict: info.nameConflict,
      isLocal: info.isLocal,
      formatId: null,
      formatString: null,
      ytdlpState: info.ytdlpState
    })
    this.downloads.set(id, info)
    this.emitStatus(id)
    if (conflict) this.emitToast({ key: 'toast.nameConflict', params: { filename: info.filename } })
    void this.pump()
    return { ok: true, id }
  }

  async pause(id: string): Promise<boolean> {
    const d = this.downloads.get(id)
    if (!d) return false
    // v1.8: a user pause is user intent — it cancels any budget
    // auto-resume and any gate override for this row.
    d.budgetPaused = false
    this.gateOverrides.delete(id)
    // Phase 6: a fallback row (engine 'aria2', actually running via
    // yt-dlp) pauses like a yt-dlp row — kill the yt-dlp job, keep the
    // .part file for resume.
    if (d.engine === 'ytdlp' || this.isFallbackRow(d)) {
      if (d.status !== 'downloading' && d.status !== 'processing') return false
      const entry = this.active.get(id)
      if (entry?.ytdlpJob) {
        entry.ytdlpJob.kill()
        this.active.delete(id)
      }
      const parts = ytdlpPartFiles(d.savePath)
      const prev = parseYtDlpState(d.ytdlpState) ?? {}
      const state: YtDlpState = {
        ...prev,
        partExists: parts.length > 0,
        ytdlExists: existsSync(`${d.savePath}.ytdl`),
        lastArgs: this.ytDlpArgs.get(id) ?? prev.lastArgs
      }
      d.status = 'paused'
      d.speedBps = 0
      d.etaSeconds = null
      d.ytdlpState = JSON.stringify(state)
      this.db.updateDownload(id, {
        status: 'paused',
        doneBytes: d.doneBytes,
        totalBytes: d.totalBytes,
        ytdlpState: d.ytdlpState
      })
      this.emitStatus(id)
      void this.pump()
      return true
    }
    if (d.status !== 'downloading') return false
    const entry = this.active.get(id)
    // v1.9: a LAN fetch pauses by aborting the transfer — the partial
    // stays on disk and resumes from the peer (Range) on resume.
    if (entry?.lanAbort) {
      entry.lanAbort.abort()
      this.active.delete(id)
      d.status = 'paused'
      d.speedBps = 0
      d.etaSeconds = null
      this.db.updateDownload(id, {
        status: 'paused',
        doneBytes: d.doneBytes,
        totalBytes: d.totalBytes
      })
      this.emitStatus(id)
      void this.pump()
      return true
    }
    if (entry?.gid) {
      const aria2 = this.aria2
      if (aria2) {
        try {
          await aria2.pause(entry.gid)
        } catch {
          // gid may be stale (aria2 restarted) — local state still wins.
        }
      }
      this.active.delete(id)
    }
    d.status = 'paused'
    d.speedBps = 0
    d.etaSeconds = null
    this.db.updateDownload(id, {
      status: 'paused',
      doneBytes: d.doneBytes,
      totalBytes: d.totalBytes
    })
    this.emitStatus(id)
    void this.pump()
    return true
  }

  async resume(id: string): Promise<boolean> {
    const d = this.downloads.get(id)
    if (!d || (d.status !== 'paused' && d.status !== 'failed' && d.status !== 'cancelled')) {
      return false
    }
    if (d.engine === 'ytdlp' || this.isFallbackRow(d)) {
      // Output already fully on disk (e.g. the app died right after the
      // merge finished)? Mark it complete instead of re-downloading.
      if (d.totalBytes > 0 && existsSync(d.savePath)) {
        try {
          if (statSync(d.savePath).size >= d.totalBytes) {
            d.doneBytes = d.totalBytes
            await this.complete(id)
            return true
          }
        } catch {
          // Stat failed — fall through to a normal resume.
        }
      }
      // NOTE: do NOT zero doneBytes here — startYtDlp / startYtDlpPlain
      // need it to detect a missing .part file (resume-state-mismatch)
      // instead of silently restarting from zero.
    } else if (!existsSync(d.savePath)) {
      d.doneBytes = 0
    }
    this.retryCount.set(id, 0)
    d.status = 'queued'
    d.errorCode = null
    d.errorMessage = null
    // v1.8: an explicit resume overrides the budget gate for this
    // row — the user just said "download it now".
    d.budgetPaused = false
    this.gateOverrides.add(id)
    this.db.updateDownload(id, {
      status: 'queued',
      doneBytes: d.doneBytes,
      errorCode: null,
      errorMessage: null
    })
    this.emitStatus(id)
    void this.pump()
    return true
  }

  async retry(id: string): Promise<boolean> {
    const d = this.downloads.get(id)
    if (
      d &&
      d.errorCode === 'resume-state-mismatch' &&
      (d.engine === 'ytdlp' || this.isFallbackRow(d))
    ) {
      // The user pressed Retry after the mismatch message: that is the
      // explicit confirmation to restart from the beginning.
      this.deleteYtDlpPartials(d.savePath)
      try {
        if (existsSync(d.savePath)) unlinkSync(d.savePath)
      } catch {
        // Best effort.
      }
      d.doneBytes = 0
      d.ytdlpState = null
      this.db.updateDownload(id, {
        doneBytes: 0,
        ytdlpState: null,
        errorCode: null,
        errorMessage: null
      })
    }
    return this.resume(id)
  }

  async cancel(id: string): Promise<boolean> {
    const d = this.downloads.get(id)
    if (!d) return false
    const entry = this.active.get(id)
    // v1.9: abort an in-flight LAN fetch first (partial deleted below).
    if (entry?.lanAbort) {
      entry.lanAbort.abort()
      this.active.delete(id)
    }
    // Phase 6: a fallback row has a yt-dlp job, not a gid — kill it like
    // a yt-dlp row, or the download keeps running after cancel.
    if (d.engine === 'ytdlp' || entry?.ytdlpJob) {
      if (entry?.ytdlpJob) {
        entry.ytdlpJob.kill()
        this.active.delete(id)
      }
      this.ytDlpArgs.delete(id)
    } else if (entry?.gid) {
      const aria2 = this.aria2
      if (aria2) {
        try {
          await aria2.remove(entry.gid)
        } catch {
          // Already gone — continue with local cleanup.
        }
      }
      this.active.delete(id)
    }
    this.deletePartialFiles(d)
    d.status = 'cancelled'
    d.speedBps = 0
    d.etaSeconds = null
    this.db.updateDownload(id, { status: 'cancelled', doneBytes: 0 })
    this.emitStatus(id)
    void this.pump()
    return true
  }

  /**
   * Next-level: stop a live-stream recording and KEEP the file.
   * The yt-dlp job is killed and removed from `active` (so the done
   * handler ignores the exit, exactly like pause/cancel). After a
   * short wait the .ts file — playable even mid-stream, no moov atom
   * needed — is completed when it exists and is non-empty; an empty
   * recording fails honestly with 'empty-recording'. Cancel still
   * deletes the file; Stop keeps it. Only yt-dlp rows with
   * liveRecord set can be stopped this way.
   */
  async stopRecording(id: string): Promise<boolean> {
    const d = this.downloads.get(id)
    if (!d) return false
    const state = parseYtDlpState(d.ytdlpState)
    if (!state?.liveRecord) return false
    if (d.status !== 'downloading' && d.status !== 'processing') return false
    const entry = this.active.get(id)
    if (entry?.ytdlpJob) {
      entry.ytdlpJob.kill()
      this.active.delete(id)
    }
    this.ytDlpArgs.delete(id)
    // Give yt-dlp a moment to flush the .ts file to disk.
    await new Promise((r) => setTimeout(r, 500))
    try {
      if (existsSync(d.savePath) && statSync(d.savePath).size > 0) {
        await this.complete(id)
        return true
      }
    } catch {
      // Stat failed — the recording is not usable.
    }
    this.fail(d, 'empty-recording', 'the recording has no data')
    return true
  }

  /**
   * Phase 5: delete a per-link extension cookies file (tiny text file
   * under userData/ext-cookies). Best-effort — a completed/removed
   * download never needs it again, and a stale temp file is harmless.
   */
  private deleteExtCookiesFile(d: DownloadInfo): void {
    const file = parseYtDlpState(d.ytdlpState)?.extCookiesFile
    if (!file) return
    this.deleteExtCookiesFilePath(file)
  }

  /** Delete an extension cookies file by path (null = nothing to do). */
  private deleteExtCookiesFilePath(file: string | null): void {
    if (!file) return
    try {
      if (existsSync(file)) unlinkSync(file)
    } catch {
      // Stale temp file — harmless.
    }
  }

  async remove(id: string, deleteFile: boolean): Promise<boolean> {
    const d = this.downloads.get(id)
    if (!d) return false
    const entry = this.active.get(id)
    // v1.9: abort a LAN fetch + drop the row from the shared index.
    if (entry?.lanAbort) {
      entry.lanAbort.abort()
      this.active.delete(id)
    }
    this.lanManager?.onDownloadRemoved(id)
    // Phase 6: see cancel() — a fallback row's yt-dlp job must be killed.
    if (d.engine === 'ytdlp' || entry?.ytdlpJob) {
      if (entry?.ytdlpJob) {
        entry.ytdlpJob.kill()
        this.active.delete(id)
      }
      this.ytDlpArgs.delete(id)
    } else if (entry?.gid) {
      const aria2 = this.aria2
      if (aria2) {
        try {
          await aria2.remove(entry.gid)
        } catch {
          // Already gone — continue with local cleanup.
        }
      }
      this.active.delete(id)
    }
    if (deleteFile) {
      this.deletePartialFiles(d)
      try {
        if (existsSync(d.savePath)) unlinkSync(d.savePath)
      } catch {
        // File may be locked — the record is still removed.
      }
    }
    this.deleteExtCookiesFile(d)
    this.extHeaders.delete(id)
    // v1.8: drop budget bookkeeping for the removed row.
    this.usageSeen.delete(id)
    this.gateOverrides.delete(id)
    this.downloads.delete(id)
    this.db.deleteDownload(id)
    void this.pump()
    return true
  }

  shutdown(): void {
    this.shutDown = true
    this.stopPoller()
    // v1.8: stop the budget tick + flush the last usage deltas.
    if (this.budgetTimer) {
      clearInterval(this.budgetTimer)
      this.budgetTimer = null
    }
    this.flushUsage()
  }

  /**
   * v1.8: a scheduled "run now" is explicit user intent (they
   * configured the schedule) — queued rows override the budget
   * gate for this run.
   */
  runScheduled(): void {
    for (const d of this.downloads.values()) {
      if (d.status === 'queued' || (d.budgetPaused && d.status === 'paused')) {
        d.budgetPaused = false
        if (d.status === 'paused') {
          d.status = 'queued'
          this.db.updateDownload(d.id, { status: 'queued' })
          this.emitStatus(d.id)
        }
        this.gateOverrides.add(d.id)
      }
    }
    void this.pump()
  }

  // ------------------------------------------------------------------
  // Phase 3: queue reorder, tray actions, History, scheduler hooks
  // ------------------------------------------------------------------

  /** The download with this URL, if any — clipboard watch uses it to dedup. */
  getByUrl(url: string): DownloadInfo | undefined {
    return [...this.downloads.values()].find((d) => d.url === url)
  }

  /** No download is queued, fetching info, downloading or processing. */
  isIdle(): boolean {
    return ![...this.downloads.values()].some((d) =>
      ['queued', 'fetching_info', 'downloading', 'processing'].includes(d.status)
    )
  }

  /**
   * Move a download to the front of the queue (lowest sort_order), so the
   * pump starts it before every other queued download. Display order is
   * unchanged — the card's "Waiting #n" position shows the new rank.
   */
  async moveToTop(id: string): Promise<boolean> {
    const d = this.downloads.get(id)
    if (!d) return false
    const ordered = [...this.downloads.values()].sort(
      (a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt
    )
    if (ordered[0]?.id === id) return true // Already first.
    const next = ordered[0].sortOrder - 1
    d.sortOrder = next
    this.db.updateDownload(id, { sortOrder: next })
    this.emitStatus(id)
    return true
  }

  /**
   * Next-level: pin / unpin a download. Pinned rows start before every
   * unpinned one (see pump). Persisted, so the pin survives restarts.
   * Returns the new pinned state, or null when the id is unknown.
   */
  async togglePin(id: string): Promise<boolean | null> {
    const d = this.downloads.get(id)
    if (!d) return null
    d.pinned = !d.pinned
    this.db.updateDownload(id, { pinned: d.pinned })
    this.emitStatus(id)
    void this.pump()
    return d.pinned
  }

  /**
   * Drag-and-drop reorder: place `id` directly before `beforeId` in queue
   * order (null = move to the end). The whole queue is renumbered in
   * whole steps of 1000 so the order never drifts into fractions.
   */
  async reorder(id: string, beforeId: string | null): Promise<boolean> {
    const d = this.downloads.get(id)
    if (!d) return false
    const rest = [...this.downloads.values()]
      .filter((x) => x.id !== id)
      .sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt)
    let insertAt = rest.length
    if (beforeId !== null) {
      const idx = rest.findIndex((x) => x.id === beforeId)
      if (idx === -1) return false
      insertAt = idx
    }
    const ordered = [...rest.slice(0, insertAt), d, ...rest.slice(insertAt)]
    ordered.forEach((x, i) => {
      x.sortOrder = (i + 1) * 1000
      this.db.updateDownload(x.id, { sortOrder: x.sortOrder })
    })
    this.emitStatus(id)
    return true
  }

  /** Pause every downloading/processing download (tray menu). */
  async pauseAll(): Promise<number> {
    let n = 0
    for (const d of [...this.downloads.values()]) {
      if (d.status === 'downloading' || d.status === 'processing') {
        if (await this.pause(d.id)) n++
      }
    }
    return n
  }

  /** Resume every paused/failed/cancelled download (tray menu, scheduler). */
  async resumeAll(): Promise<number> {
    let n = 0
    for (const d of [...this.downloads.values()]) {
      if (d.status === 'paused' || d.status === 'failed' || d.status === 'cancelled') {
        if (await this.resume(d.id)) n++
      }
    }
    return n
  }

  /** Scheduler: resume everything paused and let the pump start the queue. */
  async startScheduledRun(): Promise<number> {
    const n = await this.resumeAll()
    // v1.8: a scheduled run is user intent — queued rows override
    // the budget gate for this run too.
    this.runScheduled()
    return n
  }

  /**
   * Re-download from History. Paused/failed/cancelled → resume in place.
   * Completed → a fresh download with the same URL, reusing the same
   * yt-dlp format where one was stored (plain files go through add()).
   * Active downloads cannot be re-downloaded.
   */
  async redownload(id: string): Promise<{ ok: boolean; id?: string; error?: string }> {
    const d = this.downloads.get(id)
    if (!d) return { ok: false, error: 'unknown' }
    if (d.status === 'paused' || d.status === 'failed' || d.status === 'cancelled') {
      const ok = await this.resume(id)
      return ok ? { ok: true, id } : { ok: false, error: 'unknown' }
    }
    if (d.status !== 'completed') return { ok: false, error: 'unknown' }
    if (d.engine === 'ytdlp') {
      if (!d.formatString) return { ok: false, error: 'unknown' }
      const state = parseYtDlpState(d.ytdlpState)
      return this.addWithOptions({
        url: d.url,
        kind: d.kind === 'audio' ? 'audio' : 'video',
        formatId: d.formatId ?? '',
        formatString: d.formatString,
        qualityLabel: d.formatLabel ?? '',
        subtitles: state?.subtitles ?? false,
        subLang: state?.subLang ?? 'en',
        embedThumbnail: state?.embedThumbnail ?? false,
        clipStart: state?.clipStart ?? null,
        clipEnd: state?.clipEnd ?? null,
        embedMetadata: state?.embedMetadata ?? false,
        subMode: state?.subMode ?? 'embed',
        autoSubs: state?.autoSubs ?? false,
        thumbnailOnly: state?.thumbnailOnly ?? false,
        // Phase 4: never re-skip on an explicit re-download (plan §1).
        useArchive: false,
        savePath: d.savePath,
        filename: d.filename,
        title: d.title,
        thumbnailUrl: d.thumbnailUrl
      })
    }
    return this.add(d.url)
  }

  /**
   * Clear history: delete only finished records (completed / failed /
   * cancelled) from the DB and the in-memory map. Active downloads are
   * never touched and no file is ever deleted here.
   */
  clearHistory(): number {
    const count = this.db.clearHistory()
    for (const [id, d] of [...this.downloads.entries()]) {
      if (['completed', 'failed', 'cancelled'].includes(d.status)) {
        // Phase 5: finished rows may still hold an extension cookies file.
        this.deleteExtCookiesFile(d)
        this.extHeaders.delete(id)
        this.downloads.delete(id)
        this.retryCount.delete(id)
        this.ytDlpArgs.delete(id)
      }
    }
    return count
  }

  /**
   * Ids of finished rows whose file no longer exists on disk — the History
   * page shows the "File missing" badge for these. Queued/active rows are
   * excluded (their file simply hasn't been written yet), and so are
   * cancelled rows: cancel() deliberately deletes the partial file, so a
   * cancelled row would otherwise ALWAYS show "missing" — noise, not
   * information. Only completed/failed rows ever had a file worth losing.
   */
  historyMissing(): string[] {
    const out: string[] = []
    for (const d of this.downloads.values()) {
      if (!['completed', 'failed'].includes(d.status)) continue
      if (!existsSync(d.savePath)) out.push(d.id)
    }
    return out
  }

  /**
   * Fix 2(a): resume rows left 'queued' by a previous session. Called
   * once at startup (index.ts) — NOT from the constructor, so tests
   * that construct a second QueueManager over seeded rows stay
   * deterministic (a constructor pump would race them).
   */
  async resumeQueued(): Promise<void> {
    await this.pump()
  }

  private async pump(): Promise<void> {
    if (this.pumping || this.shutDown) return
    this.pumping = true
    try {
      for (;;) {
        // v1.6: re-check every round — a startDownload that bails out
        // on shutdown leaves its row queued, and without this the
        // loop would spin on it forever.
        if (this.shutDown) return
        const s = this.settings.get()
        const activeCount = [...this.downloads.values()].filter(
          (d) => d.status === 'downloading'
        ).length
        if (activeCount >= s.maxConcurrent) return
        // Phase 3: the queue starts by sort_order (Move to top / reorder),
        // not by age. createdAt only breaks ties. Display order is
        // unchanged — list() still returns newest first.
        // Next-level: pinned rows start before every unpinned one.
        const next = [...this.downloads.values()]
          // v1.6: conflicted rows wait for the user's choice.
          // v1.7: torrent rows wait for the file selection.
          // v1.8: metered rows wait while the budget gate holds
          // (local rows and user overrides pass through).
          .filter(
            (d) =>
              d.status === 'queued' &&
              !d.nameConflict &&
              !d.torrentSelectionPending &&
              this.gateAllows(d)
          )
          .sort(
            (a, b) =>
              Number(b.pinned) - Number(a.pinned) ||
              a.sortOrder - b.sortOrder ||
              a.createdAt - b.createdAt
          )[0]
        if (!next) return
        await this.startDownload(next)
      }
    } finally {
      this.pumping = false
    }
  }

  /**
   * Phase 7 (v1.0): Smart IPC — categorize a download into a folder.
   * Returns the category + the full folder path. Rules only; the local
   * model is NOT consulted here (the dialog must stay fast) — it runs at
   * add time, only for "Others" results.
   */
  smartCategorize(input: {
    filename: string
    kind?: 'video' | 'audio' | 'file'
    site?: string | null
    duration?: number | null
    ytCategory?: string | null
  }): { category: Category; folder: string } {
    const s = this.settings.get()
    const category = categorize({ ...input, overrides: s.organizerOverrides })
    return { category, folder: organizeDir(s.downloadDir, category, s.organizerFolders) }
  }

  /** Phase 7: Smart IPC — the smart filename for a title + template. */
  smartSuggestName(input: {
    filename: string
    title?: string | null
    height?: number | null
    uploader?: string | null
  }): { name: string } {
    const s = this.settings.get()
    return { name: suggestName({ ...input, template: s.nameTemplate }) }
  }

  /**
   * Phase 7: Smart IPC + safety net — duplicate check (DB + disk).
   * (a) DB: same URL, or same extractor+id+format, among COMPLETED rows;
   * (b) disk: same name + size in the destination folder.
   */
  checkDuplicate(q: {
    url: string
    filename: string
    saveDir: string
    totalBytes: number | null
    remoteId?: string | null
    formatId?: string | null
    /** v1.6: kind-aware URL matching (video ≠ audio ≠ file). */
    kind?: DownloadKind | null
  }): DuplicateInfo {
    const row = this.db.findCompletedDuplicate(
      q.url,
      q.remoteId ?? null,
      q.formatId ?? null,
      q.kind ?? null
    )
    if (row) {
      return {
        duplicate: true,
        kind: row.url === q.url ? 'url' : 'remote',
        existingId: row.id,
        existingName: row.filename,
        existingSize: row.totalBytes > 0 ? row.totalBytes : null,
        existingCompletedAt: row.completedAt
      }
    }
    const onDisk = findFileDuplicate(q.saveDir, q.filename, q.totalBytes)
    if (onDisk) {
      return {
        duplicate: true,
        kind: 'file',
        existingName: onDisk.name,
        existingSize: onDisk.size,
        existingCompletedAt: Math.round(onDisk.mtimeMs)
      }
    }
    return { duplicate: false }
  }

  /** Phase 7: Smart IPC — test the local-model endpoint (Settings > Smart). */
  async testLocalModel(): Promise<{ ok: boolean; error?: string }> {
    const s = this.settings.get()
    const cfg: LocalModelSettings = {
      enabled: s.localModelEnabled,
      provider: s.localModelProvider,
      endpoint: s.localModelEndpoint,
      model: s.localModelName
    }
    return testLocalModel(cfg)
  }

  /**
   * AI Assistant (post-v1.0, v1.1.0): answer one chat question.
   * Rules first, from live state. Only the `fallback` intent goes to the
   * local model — and only when the user turned the assistant's model mode
   * on. Any model failure falls back to the rules fallback answer.
   */
  async askAssistant(question: string): Promise<AssistantAnswer> {
    const s = this.settings.get()
    if (!s.assistantEnabled) {
      return {
        intent: 'fallback',
        source: 'rules',
        lines: [{ key: 'assistant.disabled' }]
      }
    }
    const snap: AssistantSnapshot = {
      downloads: this.list(),
      settings: s,
      appVersion: app.getVersion(),
      downloadDir: s.downloadDir,
      diskFreeBytes: diskFreeBytes(s.downloadDir)
    }
    const rules = answerQuestion(snap, question)
    // Next-level: a command is executed here, never sent to the model.
    // The rules lines are replaced with the honest outcome.
    if (rules.action) {
      const outcome = await this.executeAssistantCommand(rules.action)
      return { ...rules, lines: outcome }
    }
    if (rules.intent !== 'fallback' || !s.assistantLocalModel) return rules
    const prompt = buildModelPrompt(snap, question, s.language)
    const text = await askLocalModel(
      {
        enabled: true,
        provider: s.localModelProvider,
        endpoint: s.localModelEndpoint,
        model: s.localModelName
      },
      prompt
    )
    if (!text) return rules
    return { intent: 'fallback', source: 'model', lines: [], modelText: text.trim() }
  }

  /**
   * Next-level: execute an assistant command (see
   * src/main/smart/assistantCommands.ts). Download goes through the
   * extension path (same defaults + auto-pick as a pasted link);
   * control verbs reuse pause/resume/cancel/retry/moveToTop by the
   * already-resolved id. Every outcome is an honest i18n line — a
   * failed command never pretends it worked.
   */
  private async executeAssistantCommand(
    cmd: AssistantCommand
  ): Promise<{ key: string; params?: Record<string, string | number> }[]> {
    switch (cmd.type) {
      case 'download': {
        const res = await this.addFromExtension(cmd.url)
        if (res.ok) return [{ key: 'assistant.commandDownloaded', params: { url: cmd.url } }]
        if (res.error === 'playlist') return [{ key: 'assistant.commandPlaylist' }]
        if (res.error === 'duplicate')
          return [{ key: 'assistant.commandDuplicate', params: { url: cmd.url } }]
        return [{ key: 'assistant.commandFailed', params: { error: res.error ?? 'unknown' } }]
      }
      case 'pause':
        return (await this.pause(cmd.id))
          ? [{ key: 'assistant.commandPaused', params: { name: cmd.name } }]
          : [{ key: 'assistant.commandFailed', params: { error: 'not-found' } }]
      case 'resume':
        return (await this.resume(cmd.id))
          ? [{ key: 'assistant.commandResumed', params: { name: cmd.name } }]
          : [{ key: 'assistant.commandFailed', params: { error: 'not-found' } }]
      case 'cancel':
        return (await this.cancel(cmd.id))
          ? [{ key: 'assistant.commandCancelled', params: { name: cmd.name } }]
          : [{ key: 'assistant.commandFailed', params: { error: 'not-found' } }]
      case 'retry':
        return (await this.retry(cmd.id))
          ? [{ key: 'assistant.commandRetried', params: { name: cmd.name } }]
          : [{ key: 'assistant.commandFailed', params: { error: 'not-found' } }]
      case 'moveToTop':
        return (await this.moveToTop(cmd.id))
          ? [{ key: 'assistant.commandMovedTop', params: { name: cmd.name } }]
          : [{ key: 'assistant.commandFailed', params: { error: 'not-found' } }]
    }
  }

  /**
   * Phase 7: the organizer folder for a download. When the rules say
   * Others AND the local model is enabled, ask it once (5s timeout) —
   * any failure falls back to Others silently.
   */
  private async organizeSaveDir(
    baseDir: string,
    filename: string,
    input: {
      kind: 'video' | 'audio' | 'file'
      site?: string | null
      duration?: number | null
      ytCategory?: string | null
      title?: string | null
    }
  ): Promise<{ dir: string; category: Category }> {
    const s = this.settings.get()
    let category = categorize({ filename, ...input, overrides: s.organizerOverrides })
    if (category === 'Others' && s.localModelEnabled) {
      const modelCat = await askCategory(
        {
          enabled: s.localModelEnabled,
          provider: s.localModelProvider,
          endpoint: s.localModelEndpoint,
          model: s.localModelName
        },
        input.title ?? filename
      )
      if (modelCat) category = modelCat
    }
    return { dir: organizeDir(baseDir, category, s.organizerFolders), category }
  }

  /**
   * v1.9: fetch a download from a paired LAN peer. Returns true when
   * the row is settled here (completed, or paused/cancelled mid-fetch
   * with the partial kept for LAN resume); false asks the caller to
   * continue on the internet path (LAN fields cleared, partials
   * removed — a prefix from the peer is never trusted blindly).
   * Every fetched file is SHA-256-verified before completion.
   */
  private async runLanFetch(d: DownloadInfo): Promise<boolean> {
    const mgr = this.lanManager
    if (!mgr || !d.lanPeerId) return false
    const access = mgr.peerAccess(d.lanPeerId)
    const selfId = mgr.status().instanceId
    if (!access || !selfId) {
      this.clearLanPlan(d)
      return false
    }
    const s = this.settings.get()
    const capBps = s.lanSpeedCapKBps > 0 ? s.lanSpeedCapKBps * 1024 : 0
    const abort = new AbortController()
    this.active.set(d.id, { lanAbort: abort })
    d.status = 'downloading'
    d.isLocal = true
    d.errorMessage = null
    this.db.updateDownload(d.id, { status: 'downloading', isLocal: true })
    this.emitStatus(d.id)

    interface LanTarget {
      sha256: string
      size: number
      dest: string
    }
    const targets: LanTarget[] = []
    if (d.lanFiles.length > 0) {
      for (const f of d.lanFiles) {
        const dest = this.torrentFileAbsPath(d, f.path)
        if (!dest) {
          this.clearLanPlan(d)
          this.active.delete(d.id)
          return false
        }
        targets.push({ sha256: f.sha256, size: f.size, dest })
      }
    } else if (d.lanHash) {
      targets.push({ sha256: d.lanHash, size: d.totalBytes, dest: d.savePath })
    }
    if (targets.length === 0 || targets.some((t) => t.size <= 0)) {
      this.clearLanPlan(d)
      this.active.delete(d.id)
      return false
    }
    const total = targets.reduce((a, t) => a + t.size, 0)
    d.totalBytes = total
    let baseDone = 0
    let lastPersistAt = 0
    const onProgress = (doneBytes: number, speedBps: number): void => {
      d.doneBytes = baseDone + doneBytes
      d.speedBps = speedBps
      d.etaSeconds =
        speedBps > 0 && d.totalBytes > d.doneBytes
          ? Math.ceil((d.totalBytes - d.doneBytes) / speedBps)
          : null
      this.emitProgress(d)
      const now = Date.now()
      if (now - lastPersistAt >= 5000) {
        lastPersistAt = now
        this.db.updateDownload(d.id, { doneBytes: d.doneBytes, totalBytes: d.totalBytes })
      }
    }

    for (const t of targets) {
      const res = await lanFetchFile(
        access.endpoint,
        selfId,
        access.secret,
        t.sha256,
        t.size,
        t.dest,
        {
          onProgress,
          signal: abort.signal,
          speedCapBps: capBps
        }
      )
      if (this.active.get(d.id)?.lanAbort !== abort) return true // paused/cancelled/removed
      if (!res.ok) {
        if (res.error === 'aborted') return true
        logMain('info', `lan fetch ${d.filename}: ${res.error} — falling back to internet`)
        this.clearLanPlan(d)
        this.active.delete(d.id)
        this.emitToast({ key: 'toast.lanFallback', params: { filename: d.filename } })
        return false
      }
      // SHA-256 verify — size alone never proves identity.
      const sha = await sha256File(t.dest)
        .then((h) => h.toLowerCase())
        .catch(() => null)
      if (this.active.get(d.id)?.lanAbort !== abort) return true
      if (sha !== t.sha256) {
        logMain('info', `lan fetch ${d.filename}: SHA mismatch — falling back to internet`)
        this.clearLanPlan(d)
        this.active.delete(d.id)
        this.emitToast({ key: 'toast.lanFallback', params: { filename: d.filename } })
        return false
      }
      baseDone += t.size
      d.doneBytes = baseDone
    }
    this.active.delete(d.id)
    d.sha256 = targets.length === 1 ? targets[0].sha256 : d.sha256
    d.sha256CheckedAt = Date.now()
    await this.complete(d.id)
    return true
  }

  /** v1.9: drop a LAN plan + its partial files (internet fallback). */
  private clearLanPlan(d: DownloadInfo): void {
    const partials: string[] = []
    if (d.lanFiles.length > 0) {
      for (const f of d.lanFiles) {
        const dest = this.torrentFileAbsPath(d, f.path)
        if (dest) partials.push(dest)
      }
    } else if (d.lanHash) {
      partials.push(d.savePath)
    }
    for (const p of partials) {
      try {
        if (existsSync(p)) unlinkSync(p)
      } catch {
        // Locked partial — aria2 overwrite guards will surface it.
      }
    }
    d.lanPeerId = null
    d.lanPeerName = null
    d.lanHash = null
    d.lanFiles = []
    d.doneBytes = 0
    d.isLocal = this.computeIsLocal(d.url)
    this.db.updateDownload(d.id, {
      lanPeerId: null,
      lanPeerName: null,
      lanHash: null,
      lanFiles: null,
      doneBytes: 0,
      isLocal: d.isLocal
    })
  }

  private async startDownload(d: DownloadInfo): Promise<void> {
    if (this.shutDown) return
    if (d.engine === 'ytdlp') {
      await this.startYtDlp(d)
      return
    }
    // Phase 6: no aria2 on this platform — plain files go through yt-dlp.
    // Torrents cannot (yt-dlp has no torrent engine) — fail honestly.
    if (this.aria2 === null) {
      if (isTorrentUrl(d.url)) {
        this.fail(d, 'engine-missing', 'aria2 is not available on this platform')
        return
      }
      await this.startYtDlpPlain(d)
      return
    }
    const aria2 = this.aria2
    const s = this.settings.get()
    // v1.7: a torrent that never got its metadata (app died mid-prepare,
    // or an old row) prepares first instead of starting blind.
    if (isTorrentUrl(d.url) && d.torrentFiles.length === 0) {
      await this.prepareTorrent(d.id)
      return
    }
    // v1.9: LAN hostel cache. A torrent whose selection a paired peer
    // fully covers fetches from the peer; a row already carrying a LAN
    // plan (Add-dialog chip) fetches from its peer. Any LAN failure
    // falls back to the internet path below — the user never loses
    // the download because a peer went away.
    if (this.lanManager) {
      if (isTorrentUrl(d.url) && d.lanFiles.length === 0 && d.torrentSelected.length > 0) {
        try {
          const offer = await this.lanManager.lookupTorrent(d)
          if (offer?.complete) {
            d.lanPeerId = offer.peerId
            d.lanPeerName = offer.peerName
            d.lanFiles = offer.files
            d.isLocal = true
            this.db.updateDownload(d.id, {
              lanPeerId: d.lanPeerId,
              lanPeerName: d.lanPeerName,
              lanFiles: JSON.stringify(d.lanFiles),
              isLocal: true
            })
          }
        } catch {
          // Lookup is advisory — BT proceeds as usual.
        }
      }
      if (d.lanPeerId && (d.lanHash || d.lanFiles.length > 0)) {
        const handled = await this.runLanFetch(d)
        if (handled) return
      }
    }
    try {
      if (!aria2.isReady()) await aria2.start()
    } catch (err) {
      this.fail(d, 'engine-missing', (err as Error).message)
      return
    }
    if (d.totalBytes > 0) {
      const free = diskFreeBytes(s.downloadDir)
      if (free !== null && free < d.totalBytes) {
        this.fail(d, 'no-space', '')
        return
      }
    }
    const effLimit = this.effectiveLimitKBps(d)
    // Phase 7: Smart Download — connections from the measured network
    // class (fast 16 / medium 16 / slow 8 / unstable 4). When Smart
    // Download is off, the Settings value is used as before.
    // v1.6: a per-task tuner override wins over both. aria2 caps
    // max-connection-per-server at 16; split may go to 32 (extra
    // splits help when mirrors/multiple servers serve the file).
    const autoConns = s.smartDownload ? this.adaptive.connections() : s.connectionsPerDownload
    const conns = d.connectionsOverride > 0 ? d.connectionsOverride : autoConns
    this.lastAdaptiveConns = autoConns
    const opts: Record<string, string | string[]> = {
      dir: dirname(d.savePath),
      'max-connection-per-server': String(Math.min(16, conns)),
      split: String(conns),
      continue: 'true',
      'allow-overwrite': 'false',
      'auto-file-renaming': 'false',
      'max-overall-download-limit': s.speedLimitKBps > 0 ? String(s.speedLimitKBps * 1024) : '0',
      // Phase 7: per-download cap (0 = no cap beyond the global one).
      'max-download-limit': effLimit > 0 ? String(effLimit * 1024) : '0'
    }
    // Phase 4: aria2 ignores `out` for torrents — the real filename
    // comes from the torrent metadata (fixed up by the poll tick).
    if (!isTorrentUrl(d.url)) opts['out'] = basename(d.savePath)
    // v1.7: file selection + staged priorities.
    if (isTorrentUrl(d.url) && d.torrentSelected.length > 0) {
      Object.assign(opts, torrentSelectOptions(torrentSelectionOf(d)))
    }
    // Phase 3: proxy applies to aria2 too (yt-dlp gets it via baseArgs).
    if (s.proxyUrl) opts['all-proxy'] = s.proxyUrl
    // Phase 5: per-link headers the browser extension sent (User-Agent /
    // Referer / Cookie). aria2's `header` option takes a list of strings.
    const ext = this.extHeaders.get(d.id)
    if (ext && ext.length > 0) opts['header'] = ext
    // v1.6: GitHub/HF mirror race — probe the original + configured
    // mirror templates in parallel; the fastest validated candidate
    // leads, the rest become aria2 fallback URIs. With no templates
    // configured this is a no-op (original-only). Credential headers
    // are stripped when a mirror is in play: aria2 sends `header` to
    // every URI, and origin cookies must not leak to a mirror.
    let raceWinner: string | null = null
    let raceFallbacks: string[] = []
    if (s.mirrorRaceEnabled && !isTorrentUrl(d.url) && isMirrorEligible(d.url)) {
      const candidates = buildMirrorCandidates(d.url, s.mirrorTemplates)
      if (candidates.length > 1) {
        const race = await raceMirrors(candidates, makeMirrorProbe())
        raceWinner = race.winner
        raceFallbacks = race.fallbacks
        logMain(
          'info',
          `mirror race ${d.filename}: winner=${race.winner} fallbacks=${race.fallbacks.length} usedMirror=${race.usedMirror}`
        )
        if (race.usedMirror && ext && ext.length > 0) {
          const stripped = stripAuthHeaders(ext)
          if (stripped.length > 0) opts['header'] = stripped
          else delete opts['header']
        }
      }
    }
    try {
      // Next-level: mirrors ride along when the Local API sent them —
      // aria2 tries them for the same file when the main URL stalls.
      // v1.6: race fallbacks join them behind the race winner.
      const extMirrors = this.extMirrorUrls.get(d.id) ?? []
      const mirrors = [...raceFallbacks, ...extMirrors]
      const mainUrl = raceWinner ?? d.url
      const gid =
        mirrors.length > 0
          ? await aria2.addUris(mainUrl, mirrors, opts)
          : d.url.startsWith('file:')
            ? await aria2.addTorrent(readFileSync(fileURLToPath(d.url)).toString('base64'), opts)
            : await aria2.addUri(mainUrl, opts)
      // Phase 7: addUri does NOT apply the global option — aria2 keeps
      // whatever max-overall-download-limit it already had (e.g. 200 KB/s
      // from an earlier limit). Sync it explicitly, so a limit that was
      // raised back to unlimited (or changed) actually takes effect for
      // this download — and so a limit set in settings applies after an
      // aria2 restart, when the fresh process starts unlimited.
      try {
        await aria2.changeGlobalOption({
          'max-overall-download-limit': s.speedLimitKBps > 0 ? String(s.speedLimitKBps * 1024) : '0'
        })
      } catch {
        // Best-effort: the per-download cap still applies.
      }
      // v1.6: shutdown raced this start — leave the row queued in the
      // db for the next launch instead of writing into a closing db.
      if (this.shutDown) return
      d.status = 'downloading'
      d.startedAt = d.startedAt ?? Date.now()
      d.errorCode = null
      d.errorMessage = null
      this.active.set(d.id, { gid, lastPersistedAt: Date.now() })
      this.db.updateDownload(d.id, {
        status: 'downloading',
        startedAt: d.startedAt,
        errorCode: null,
        errorMessage: null
      })
      this.emitStatus(d.id)
      this.ensurePoller()
    } catch (err) {
      if (!this.shutDown) this.fail(d, 'engine', (err as Error).message)
    }
  }

  private buildYtDlpOpts(d: DownloadInfo): YtDlpDownloadOpts {
    const state = parseYtDlpState(d.ytdlpState)
    return {
      url: d.url,
      savePath: d.savePath,
      formatString: d.formatString ?? '',
      kind: d.kind === 'audio' ? 'audio' : 'video',
      audioBitrate: state?.audioBitrate,
      subtitles: state?.subtitles ?? false,
      subLang: state?.subLang ?? 'en',
      embedThumbnail: state?.embedThumbnail ?? false,
      container: state?.container ?? 'mp4',
      useAria2: YTDLP_USE_ARIA2,
      clipStart: state?.clipStart ?? null,
      clipEnd: state?.clipEnd ?? null,
      embedMetadata: state?.embedMetadata ?? false,
      subMode: state?.subMode ?? 'embed',
      autoSubs: state?.autoSubs ?? false,
      thumbnailOnly: state?.thumbnailOnly ?? false,
      useArchive: state?.useArchive ?? false,
      cookiesFile: state?.extCookiesFile ?? null,
      userAgent: state?.userAgent ?? null,
      referer: state?.referer ?? null,
      // Next-level: live-stream recording (raw .ts, no merge).
      liveRecord: state?.liveRecord ?? false,
      // Phase 7: yt-dlp gets --limit-rate at start.
      speedLimitKBps: this.effectiveLimitKBps(d),
      // Phase 7: concurrent fragments from the measured network class.
      // A resumed download reuses stored lastArgs (old -N) — the new
      // fragment count applies to the NEXT FRESH download only.
      fragments: this.settings.get().smartDownload ? this.adaptive.fragments() : undefined
    }
  }

  /**
   * Attach per-link headers (User-Agent / Referer / Cookie) the browser
   * extension sent, for a plain-file download the Add dialog just
   * confirmed. Called by the IPC handler right after queue.add returns
   * — add() starts the download via an async pump(), so the headers
   * are in place before aria2 is given the URL. Mirrors the
   * addFromExtension behaviour for the dialog-first flow.
   */
  setExtHeaders(id: string, headers: string[]): void {
    if (headers.length > 0) this.extHeaders.set(id, headers)
  }

  /**
   * Phase 5: add a download sent by the browser extension's Local API.
   * The extension sends one URL with no quality choice — the app picks
   * the Settings defaults, exactly like the dialog's batch path:
   * torrents/plain files → aria2 (with the extension's headers when
   * given); videos → yt-dlp at the default quality, audio-only URLs as
   * 320kbps MP3. A playlist URL is refused with 'playlist' — picking
   * entries needs the app's Add dialog, and silently queueing a whole
   * playlist from one click would be a surprise.
   */
  async addFromExtension(
    url: string,
    opts: {
      kind?: 'video' | 'audio' | 'auto'
      quality?: string
      cookiesFile?: string | null
      userAgent?: string | null
      referer?: string | null
      headers?: string[]
      /** Next-level: mirror URLs for a plain-file download (Local API). */
      mirrors?: string[]
    } = {}
  ): Promise<{
    ok: boolean
    id?: string
    error?: string
    errorDetail?: string
  }> {
    // v1.6: unwrap wrappers/shorteners before routing (a t.co link to
    // a playlist must still be recognized as a playlist).
    const trimmed = (await unwrapUrl(url.trim(), (u, init) => fetch(u, init))).url
    let parsed: URL
    try {
      parsed = new URL(trimmed)
    } catch {
      return { ok: false, error: 'invalid-url' }
    }
    if (
      parsed.protocol !== 'http:' &&
      parsed.protocol !== 'https:' &&
      parsed.protocol !== 'magnet:'
    ) {
      return { ok: false, error: 'unsupported-url' }
    }
    // A playlist/channel URL never downloads directly — it needs the Add
    // dialog so entries can be picked. Answer from the URL shape alone:
    // fetchInfo's flat-playlist fetch can hang past the 60s timeout on a
    // slow channel, and the fallback single-video fetch burns another
    // 60s, so the extension button would spin for 2+ minutes and then
    // fail without ever opening the dialog.
    if (looksLikePlaylist(trimmed)) {
      return { ok: false, error: 'playlist' }
    }
    const netOverride = {
      cookiesFile: opts.cookiesFile ?? null,
      userAgent: opts.userAgent ?? null,
      referer: opts.referer ?? null
    }
    const res = await this.fetchInfo(trimmed, netOverride)
    if (!res.ok) {
      return { ok: false, error: res.error ?? 'unknown', errorDetail: res.errorDetail }
    }
    if (res.torrent) {
      // Torrents never use the per-link cookies file — drop it so it
      // does not linger (the Local API only unlinks on failure).
      this.deleteExtCookiesFilePath(opts.cookiesFile ?? null)
      return this.add(trimmed)
    }
    if (res.plainFile) {
      const added = await this.add(trimmed, undefined, { mirrors: opts.mirrors })
      if (added.ok && added.id && opts.headers && opts.headers.length > 0) {
        this.extHeaders.set(added.id, opts.headers)
      }
      // Plain files get cookies as a request header, not a file.
      this.deleteExtCookiesFilePath(opts.cookiesFile ?? null)
      return added
    }
    if (res.playlist) {
      return { ok: false, error: 'playlist' }
    }
    if (!res.info) return { ok: false, error: 'unknown' }
    const s = this.settings.get()
    const info = res.info
    const hasVideo = info.formats.some((f) => f.height !== null)
    const kind: 'video' | 'audio' =
      opts.kind === 'video' || opts.kind === 'audio' ? opts.kind : hasVideo ? 'video' : 'audio'
    const container = s.videoContainer
    const name =
      kind === 'video'
        ? `${sanitizeFilename(info.title)}.${container}`
        : `${sanitizeFilename(info.title)}.mp3`
    // Next-level: AI auto quality pick — the best available height at or
    // below the Settings cap (or the explicit quality when the caller
    // gave one). OFF = the Settings cap verbatim, as before.
    const cap = Number(s.defaultVideoQuality)
    const pickedHeight =
      kind === 'video' && s.autoQuality
        ? pickHeight(
            info.formats.map((f) => f.height ?? 0),
            cap
          )
        : null
    const height =
      opts.quality && /^\d{3,4}$/.test(opts.quality) ? opts.quality : String(pickedHeight ?? cap)
    const bitrate =
      opts.quality && ['320', '192', '128'].includes(opts.quality)
        ? opts.quality
        : s.defaultAudioBitrate
    // Next-level: AI auto subtitles pick — the Settings language first,
    // English next, auto-captions as a fallback. OFF = no subtitles,
    // as before.
    const subPick = pickSubtitles(
      info.subtitleLangs,
      info.autoCaptionLangs,
      s.subtitleLang,
      s.autoSubtitles
    )
    // Security: the extension-supplied path is built through the
    // containment-checked helper — a hostile title can never escape the
    // download folder.
    const savePath = resolveDownloadPath(s.downloadDir, name)
    return this.addWithOptions({
      url: trimmed,
      kind,
      formatId: kind === 'video' ? `${height}p` : `mp3-${bitrate}`,
      formatString:
        kind === 'video' ? `bv*[height<=${height}]+ba/b[height<=${height}]` : 'bestaudio',
      qualityLabel: kind === 'video' ? `${height}p` : `${bitrate} kbps`,
      subtitles: subPick !== null,
      subLang: subPick?.lang ?? s.subtitleLang,
      embedThumbnail: false,
      embedMetadata: s.embedMetadataDefault,
      clipStart: null,
      clipEnd: null,
      subMode: 'embed',
      autoSubs: subPick?.autoSubs ?? false,
      thumbnailOnly: false,
      useArchive: false,
      extCookiesFile: opts.cookiesFile ?? null,
      userAgent: opts.userAgent ?? null,
      referer: opts.referer ?? null,
      savePath,
      filename: name,
      title: info.title,
      thumbnailUrl: info.thumbnail,
      // Phase 7: duplicate identity + smart filename inputs.
      videoId: info.videoId,
      extractor: info.extractor,
      height: kind === 'video' ? Number(height) : null,
      uploader: info.uploader
    })
  }

  private async startYtDlp(d: DownloadInfo): Promise<void> {
    if (!this.ytdlp) {
      this.fail(d, 'engine-missing', 'yt-dlp not configured')
      return
    }
    const s = this.settings.get()
    // Resume-state check (§8): bytes were downloaded before but no .part
    // file survives — the state is gone. Never silently restart from zero.
    if (d.doneBytes > 0 && !existsSync(d.savePath)) {
      const parts = ytdlpPartFiles(d.savePath)
      if (parts.length === 0) {
        this.fail(d, 'resume-state-mismatch', 'part file missing, doneBytes > 0')
        return
      }
    }
    if (d.totalBytes > 0) {
      const free = diskFreeBytes(s.downloadDir)
      if (free !== null && free < d.totalBytes) {
        this.fail(d, 'no-space', '')
        return
      }
    }
    const opts = this.buildYtDlpOpts(d)
    const state = parseYtDlpState(d.ytdlpState)
    // Phase 7: a resumed download reuses stored args — rewrite the limit
    // inside them so the CURRENT limit is what the new process gets.
    // Honest limit (proven by CLI test 2026-11-22): yt-dlp's HLS/DASH
    // resume keeps the ORIGINAL throttle — a changed limit does NOT take
    // effect on a resumed fragmented download, it takes effect on the
    // NEXT fresh download. aria2 resumes DO apply the new limit.
    const args =
      state?.lastArgs && state.lastArgs.length > 0
        ? rewriteLimitRate(state.lastArgs, this.effectiveLimitKBps(d))
        : this.ytdlp.buildArgs(opts)
    d.status = 'downloading'
    d.startedAt = d.startedAt ?? Date.now()
    d.errorCode = null
    d.errorMessage = null
    this.ytDlpArgs.set(d.id, args)
    this.db.updateDownload(d.id, {
      status: 'downloading',
      startedAt: d.startedAt,
      errorCode: null,
      errorMessage: null,
      ytdlpState: JSON.stringify({
        ...(state ?? {}),
        lastArgs: args,
        partExists: ytdlpPartFiles(d.savePath).length > 0
      })
    })
    this.emitStatus(d.id)
    // How many formats yt-dlp reported fully downloaded ('finished' fires
    // once per format file). The rename-race recovery below only runs when
    // at least one format verifiably finished.
    let finishedCount = 0
    const { job, done } = this.ytdlp.runDownload(args, {
      onProgress: (p) => {
        // Issue #3: yt-dlp reports per-format totals — for a merged
        // video+audio download the last line is the audio stream's size.
        // Never let the total shrink mid-download; completion takes the
        // real merged size from disk (see complete()).
        if (p.totalBytes > 0) d.totalBytes = Math.max(d.totalBytes, p.totalBytes)
        if (p.totalBytes > 0 || p.doneBytes > 0) d.doneBytes = p.doneBytes
        d.speedBps = p.speedBps
        d.etaSeconds = p.etaSeconds
        // Phase 7: feed the adaptive sampler (yt-dlp speeds).
        if (p.speedBps > 0) this.adaptive.sample(p.speedBps)
        if (p.status === 'finished') {
          finishedCount++
          if (d.status === 'downloading') {
            // All fragments are in — now merging/converting.
            d.status = 'processing'
            d.speedBps = 0
            d.etaSeconds = null
            this.db.updateDownload(d.id, {
              status: 'processing',
              totalBytes: d.totalBytes,
              doneBytes: d.doneBytes
            })
            this.emitStatus(d.id)
          }
          return
        }
        this.emitProgress(d)
      },
      onLog: () => {
        // Log tail lives on the job (used for "Copy details" on failure).
      }
    })
    this.active.set(d.id, { ytdlpJob: job })
    const { code, stderr } = await done
    // Pause/cancel already removed this job from `active` — ignore the exit.
    if (this.active.get(d.id)?.ytdlpJob !== job) return
    this.active.delete(d.id)
    this.ytDlpArgs.delete(d.id)
    if (code === 0) {
      // Phase 4: yt-dlp skipped this one — it is already in the download
      // archive. A file on disk means the earlier download is the result;
      // no file means it was downloaded before and skipped now.
      if (stderr.includes('has already been recorded in the archive')) {
        if (existsSync(d.savePath)) {
          await this.complete(d.id)
          return
        }
        this.fail(
          d,
          'already-downloaded',
          stderr.slice(0, 300) || 'already recorded in the download archive'
        )
        return
      }
      if (!existsSync(d.savePath)) {
        this.fail(d, 'unknown', stderr.slice(0, 300) || 'yt-dlp exited 0 but no output file')
        return
      }
      await this.complete(d.id)
      return
    }
    // Non-zero exit (or killed by something else). First: the Windows
    // rename race — yt-dlp finished downloading but its final rename hit a
    // transient file lock (WinError 32). If at least one format verifiably
    // finished, redo the rename + merge ourselves instead of failing a
    // download whose bytes are all on disk.
    if (stderr.includes('Unable to rename file') && finishedCount >= 1) {
      const state = parseYtDlpState(d.ytdlpState)
      const recovered = await this.ytdlp.recoverRenameRace(
        d.savePath,
        d.kind === 'audio' ? 'audio' : 'video',
        state?.audioBitrate ?? '320'
      )
      if (recovered) {
        await this.complete(d.id)
        return
      }
    }
    // Otherwise: map + retry with backoff.
    const mapped = mapEngineError(stderr)
    await this.handleError(d.id, stderr, mapped.code)
  }

  /**
   * Phase 6: plain-file download through yt-dlp — the aria2-missing
   * fallback on macOS/Linux. Same shape as startYtDlp (resume-state
   * check, progress events, map + retry), but no format selection, no
   * merge step and no rename-race recovery (a plain file has nothing to
   * merge). The row keeps engine 'aria2' in the DB, so a later restart
   * routes it here again.
   */
  private async startYtDlpPlain(d: DownloadInfo): Promise<void> {
    if (!this.ytdlp) {
      this.fail(d, 'engine-missing', 'yt-dlp not configured')
      return
    }
    const s = this.settings.get()
    // Resume-state check (§8): bytes were downloaded before but no .part
    // file survives — the state is gone. Never silently restart from zero.
    if (d.doneBytes > 0 && !existsSync(d.savePath)) {
      const parts = ytdlpPartFiles(d.savePath)
      if (parts.length === 0) {
        this.fail(d, 'resume-state-mismatch', 'part file missing, doneBytes > 0')
        return
      }
    }
    if (d.totalBytes > 0) {
      const free = diskFreeBytes(s.downloadDir)
      if (free !== null && free < d.totalBytes) {
        this.fail(d, 'no-space', '')
        return
      }
    }
    const ytdlp = this.ytdlp
    // Phase 7: same lastArgs rewrite as startYtDlp (same yt-dlp resume
    // caveat as above — the rewritten limit is passed, but a resumed
    // fragmented download keeps its original throttle).
    const stored = this.ytDlpArgs.get(d.id)
    const args = stored
      ? rewriteLimitRate(stored, this.effectiveLimitKBps(d))
      : ytdlp.buildPlainArgs(d.url, d.savePath, this.effectiveLimitKBps(d))
    d.status = 'downloading'
    d.startedAt = d.startedAt ?? Date.now()
    d.errorCode = null
    d.errorMessage = null
    this.ytDlpArgs.set(d.id, args)
    this.db.updateDownload(d.id, {
      status: 'downloading',
      startedAt: d.startedAt,
      errorCode: null,
      errorMessage: null
    })
    this.emitStatus(d.id)
    const { job, done } = ytdlp.runDownload(args, {
      onProgress: (p) => {
        // Issue #3: yt-dlp reports per-format totals — for a merged
        // video+audio download the last line is the audio stream's size.
        // Never let the total shrink mid-download; completion takes the
        // real merged size from disk (see complete()).
        if (p.totalBytes > 0) d.totalBytes = Math.max(d.totalBytes, p.totalBytes)
        if (p.totalBytes > 0 || p.doneBytes > 0) d.doneBytes = p.doneBytes
        d.speedBps = p.speedBps
        d.etaSeconds = p.etaSeconds
        // Phase 7: feed the adaptive sampler (yt-dlp speeds).
        if (p.speedBps > 0) this.adaptive.sample(p.speedBps)
        if (p.status === 'finished') {
          if (d.status === 'downloading') {
            // All bytes are in — yt-dlp is doing the final rename.
            d.status = 'processing'
            d.speedBps = 0
            d.etaSeconds = null
            this.db.updateDownload(d.id, {
              status: 'processing',
              totalBytes: d.totalBytes,
              doneBytes: d.doneBytes
            })
            this.emitStatus(d.id)
          }
          return
        }
        this.emitProgress(d)
      },
      onLog: () => {
        // Log tail lives on the job (used for "Copy details" on failure).
      }
    })
    this.active.set(d.id, { ytdlpJob: job })
    const { code, stderr } = await done
    // Pause/cancel already removed this job from `active` — ignore the exit.
    if (this.active.get(d.id)?.ytdlpJob !== job) return
    this.active.delete(d.id)
    this.ytDlpArgs.delete(d.id)
    if (code === 0) {
      if (!existsSync(d.savePath)) {
        this.fail(d, 'unknown', stderr.slice(0, 300) || 'yt-dlp exited 0 but no output file')
        return
      }
      await this.complete(d.id)
      return
    }
    // Otherwise: map + retry with backoff.
    const mapped = mapEngineError(stderr)
    await this.handleError(d.id, stderr, mapped.code)
  }

  private ensurePoller(): void {
    // v1.6: a startDownload still in flight during shutdown must not
    // re-arm the poller after stopPoller ran (it would tick forever).
    if (this.pollTimer || this.shutDown) return
    this.pollTimer = setInterval(() => void this.pollTick(), 500)
  }

  private stopPoller(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer)
      this.pollTimer = null
    }
  }

  private async pollTick(): Promise<void> {
    if (this.shutDown) return
    const hasAria2 = [...this.active.values()].some((e) => e.gid)
    if (!hasAria2) {
      this.stopPoller()
      return
    }
    // Phase 6: a gid can only exist when aria2 exists, but the field is
    // nullable now — narrow it once for the whole tick.
    const aria2 = this.aria2
    if (!aria2) {
      this.stopPoller()
      return
    }
    for (const [id, entry] of [...this.active.entries()]) {
      const d = this.downloads.get(id)
      if (!d) {
        this.active.delete(id)
        continue
      }
      if (!entry.gid) continue // yt-dlp pushes progress; it is never polled.
      try {
        const st = await aria2.tellStatus(entry.gid)
        const total = Number(st.totalLength || 0)
        const done = Number(st.completedLength || 0)
        const speed = Number(st.downloadSpeed || 0)
        // aria2 reports 0/0 before it has fetched headers — never let those
        // early ticks clobber the known size / done bytes (e.g. from HEAD or
        // a previous session).
        // v1.7: a torrent with a file selection keeps its SELECTED total
        // (aria2's totalLength is the whole torrent; its completedLength
        // counts shared-piece bytes too, so clamp done to the selection).
        const torrentSelectionTotal =
          isTorrentUrl(d.url) && d.torrentFiles.length > 0 && d.totalBytes > 0
        if (total > 0 && !torrentSelectionTotal) d.totalBytes = total
        if (total > 0 || done > 0) {
          d.doneBytes = torrentSelectionTotal ? Math.min(done, d.totalBytes) : done
        }
        d.speedBps = speed
        // Phase 7: feed the adaptive sampler (aria2 speeds, 500ms ticks).
        if (speed > 0) this.adaptive.sample(speed)
        d.etaSeconds =
          speed > 0 && d.totalBytes > d.doneBytes
            ? Math.round((d.totalBytes - d.doneBytes) / speed)
            : null
        // v1.5: aria2 piece map + engine detail for the chunk-map line/drawer.
        if (typeof st.bitfield === 'string') d.pieceBitfield = st.bitfield
        d.numPieces = Number(st.numPieces || 0) || d.numPieces
        d.pieceLength = Number(st.pieceLength || 0) || d.pieceLength
        d.connections = Number(st.connections || 0)
        d.seeders = Number(st.numSeeders || 0)
        // v1.7: upload side of the swarm (ratio feeds the drawer).
        d.uploadBytes = Number(st.uploadLength || 0)
        d.uploadSpeedBps = Number(st.uploadSpeed || 0)
        d.ratio = d.doneBytes > 0 ? d.uploadBytes / d.doneBytes : 0

        // Phase 4: torrents ignore aria2's `out` — the real file path
        // comes from the torrent metadata. Fix the row up on first sight.
        // v1.7: the representative path is the first SELECTED file (a
        // deselected first file never lands on disk).
        if (isTorrentUrl(d.url)) {
          if (st.files && d.torrentFiles.length > 0) {
            d.torrentFiles = d.torrentFiles.map((f, i) => ({
              ...f,
              completedLength: Number(st.files?.[i]?.completedLength || f.completedLength)
            }))
          }
          const repIndex = d.torrentSelected.length > 0 ? Math.min(...d.torrentSelected) : 1
          const realPath = st.files?.[repIndex - 1]?.path ?? st.files?.[0]?.path
          if (realPath && realPath !== d.savePath) {
            d.filename = basename(realPath)
            d.savePath = realPath
            this.db.updateDownload(id, { filename: d.filename, savePath: realPath })
          }
          // v1.7: swarm detail at ~2s cadence (getPeers is heavier
          // than tellStatus; the drawer does not need 500ms peers).
          if (Date.now() - (entry.lastPeerPollAt ?? 0) >= 2000) {
            entry.lastPeerPollAt = Date.now()
            try {
              const peers = await aria2.getPeers(entry.gid)
              d.peers = peers.length
              d.seeders = peers.filter((p) => p.seeder === 'true').length
              d.leechers = Math.max(0, d.peers - d.seeders)
              d.topPeerDownBps = peers.reduce(
                (a, p) => Math.max(a, Number(p.downloadSpeed || 0)),
                0
              )
              d.topPeerUpBps = peers.reduce((a, p) => Math.max(a, Number(p.uploadSpeed || 0)), 0)
            } catch {
              // getPeers fails for non-torrent gids mid-transition — keep last values.
            }
            if (d.dhtEnabled === null) {
              try {
                const g = await aria2.getGlobalOption()
                d.dhtEnabled = g['enable-dht'] === 'true'
              } catch {
                // Unknown stays unknown; retried next peer poll.
              }
            }
          }
          // v1.7: staged priorities — widen select-file once every
          // high-priority file is complete.
          const sel = torrentSelectionOf(d)
          if (shouldExpandSelection(sel, d.torrentFiles)) {
            d.torrentSelectionExpanded = true
            try {
              await aria2.changeOption(entry.gid, torrentSelectOptions(torrentSelectionOf(d)))
            } catch {
              // Best-effort — the next start applies the widened selection.
            }
            this.db.updateDownload(id, { torrentSelection: torrentSelectionJson(d) })
          }
        }

        // Disk filled up mid-download: pause with a clear reason.
        if (total > 0) {
          const free = diskFreeBytes(this.settings.get().downloadDir)
          if (free !== null && free + done < total) {
            await this.pause(id)
            this.fail(d, 'no-space', '')
            continue
          }
        }

        this.emitProgress(d)
        const now = Date.now()
        if (now - (entry.lastPersistedAt ?? 0) > 5000) {
          this.db.updateDownload(id, { totalBytes: total, doneBytes: done })
          entry.lastPersistedAt = now
        }

        if (st.status === 'complete' && st.followedBy?.length) {
          // Magnet link: aria2 first completes a tiny metadata download
          // (~165 bytes), then starts the real file download under a new
          // GID. Follow it — marking the row complete here would report
          // a "completed" torrent whose file is just the metadata blob.
          const nextGid = st.followedBy[0]
          try {
            await aria2.removeDownloadResult(entry.gid)
          } catch {
            // Session cleanup is best-effort.
          }
          entry.gid = nextGid
          entry.lastPersistedAt = Date.now()
          // v1.7: make sure the file selection governs the real
          // download gid, not just the metadata gid.
          if (d.torrentSelected.length > 0) {
            try {
              await aria2.changeOption(nextGid, torrentSelectOptions(torrentSelectionOf(d)))
            } catch {
              // The addUri options may already carry it — best-effort.
            }
          }
          continue
        }
        if (st.status === 'complete') {
          await this.complete(id)
        } else if (st.status === 'error') {
          // v1.6: pass aria2's numeric errorCode too — the taxonomy
          // maps it precisely (13 = name conflict, 9 = disk full, ...).
          await this.handleError(id, st.errorMessage ?? 'aria2 error', undefined, st.errorCode)
        } else if (st.status === 'removed') {
          this.active.delete(id)
        }
      } catch (err) {
        const msg = (err as Error).message.toLowerCase()
        if (msg.includes('not found') || msg.includes('no such')) {
          // gid is gone (aria2 restarted) — keep the partial file, let the
          // user resume; the DB already holds the done bytes.
          this.active.delete(id)
          if (d.status === 'downloading') {
            d.status = 'paused'
            this.db.updateDownload(id, { status: 'paused' })
            this.emitStatus(id)
          }
        }
        // Other RPC errors (aria2 mid-restart) — next tick retries.
      }
    }
    // Phase 7: live connection adjustment — every ~10s, if the measured
    // class changed, retune the active aria2 downloads. Best-effort:
    // aria2 may ignore changeOption for a finished/queued gid, and the
    // next FRESH download always uses the new value.
    if (this.settings.get().smartDownload) {
      const now = Date.now()
      const conns = this.adaptive.connections()
      if (now - this.lastAdaptiveAt >= 10_000 && conns !== this.lastAdaptiveConns) {
        this.lastAdaptiveAt = now
        this.lastAdaptiveConns = conns
        for (const [aid, aentry] of [...this.active.entries()]) {
          if (!aentry.gid) continue
          // v1.6: a per-task tuner override wins over the adaptive class.
          if ((this.downloads.get(aid)?.connectionsOverride ?? 0) > 0) continue
          try {
            await aria2.changeOption(aentry.gid, {
              'max-connection-per-server': String(Math.min(16, conns)),
              split: String(conns)
            })
          } catch {
            // Best-effort — the next fresh download uses the new value.
          }
        }
        logMain('info', `smartDownload: live connections -> ${conns} (${this.adaptive.classify()})`)
      }
    }
    if (![...this.active.values()].some((e) => e.gid)) this.stopPoller()
  }

  private async complete(id: string): Promise<void> {
    const d = this.downloads.get(id)
    if (!d) return
    const entry = this.active.get(id)
    this.active.delete(id)
    if (entry?.gid) {
      const aria2 = this.aria2
      if (aria2) {
        try {
          await aria2.removeDownloadResult(entry.gid)
        } catch {
          // Session cleanup is best-effort.
        }
      }
    }
    d.status = 'completed'
    // Phase 6: a fallback row's totals come from the file, like a yt-dlp
    // row's — yt-dlp may never have reported a total for a plain file.
    if (d.engine === 'ytdlp' || this.isFallbackRow(d)) {
      // Issue #3: the merged file is the truth. yt-dlp progress reports
      // per-format totals (the last one is usually the audio stream), so
      // a merged video+audio row used to keep the audio-only size.
      // Always take the total from the file on disk.
      try {
        const size = statSync(d.savePath).size
        d.doneBytes = size
        d.totalBytes = size
      } catch {
        // Keep the progress values.
      }
    } else {
      d.doneBytes = d.totalBytes
    }
    d.speedBps = 0
    d.etaSeconds = null
    d.connections = 0
    d.seeders = 0
    d.peers = 0
    d.leechers = 0
    d.uploadSpeedBps = 0
    d.topPeerDownBps = 0
    d.topPeerUpBps = 0
    if (d.numPieces > 0) d.pieceBitfield = 'f'.repeat(Math.ceil(d.numPieces / 4))
    d.completedAt = Date.now()
    // v1.7: aria2 writes shared-piece bytes into deselected files (a
    // small file sharing a piece with a selected one lands in full).
    // "Not selected" must mean "not on disk": remove deselected files
    // this download created (mtime guard protects pre-existing files).
    if (isTorrentUrl(d.url) && d.torrentFiles.length > 0) {
      this.removeDeselectedTorrentFiles(d)
    }
    // Phase 5: the per-link extension cookies file is no longer needed —
    // a completed download never re-runs (re-download builds fresh opts).
    this.deleteExtCookiesFile(d)
    this.db.updateDownload(id, {
      status: 'completed',
      totalBytes: d.totalBytes,
      doneBytes: d.doneBytes,
      completedAt: d.completedAt
    })
    this.emitStatus(id)
    // v1.9: a fresh completion joins the LAN shared index (no-op
    // while sharing is off).
    this.lanManager?.onDownloadCompleted(d)
    // v2.0: Study-pack post work (notes/translation) — a no-op
    // while Study mode is off.
    this.studyManager?.onDownloadCompleted(d)
    // v1.8: final usage flush + gate override cleanup.
    this.flushUsage()
    this.gateOverrides.delete(id)
    d.budgetPaused = false
    // Security: Mark-of-the-Web + Defender scan (best-effort, never
    // blocks completion — a threat only warns, it never fails the file).
    void this.runPostDownloadSecurity(d)
    // v1.8: completion webhook + post-download intelligence
    // (publisher verify, perceptual dupe check, clean-rename,
    // category suggestion) — all fire-and-forget, never blocking.
    this.fireWebhook(d, 'download.completed')
    void this.runPostCompleteIntelligence(d)
    void this.pump()
  }

  /** v1.8: POST the completion/failure webhook when enabled. */
  private fireWebhook(d: DownloadInfo, event: 'download.completed' | 'download.failed'): void {
    const s = this.settings.get()
    if (!s.webhookEnabled || !s.webhookUrl) return
    const payload = buildWebhookEvent(d, event)
    void sendWebhook(s.webhookUrl, payload).then((ok) => {
      logMain('info', `webhook ${event} for ${d.filename}: ${ok ? 'delivered' : 'failed'}`)
    })
  }

  /**
   * v1.8: post-completion intelligence. Every step is guarded and
   * fail-soft — a completed download stays completed whatever
   * happens here.
   */
  private async runPostCompleteIntelligence(d: DownloadInfo): Promise<void> {
    const s = this.settings.get()
    try {
      if (s.publisherVerify && parseGithubReleaseUrl(d.url)) {
        await this.verifyPublisher(d.id)
      }
    } catch {
      // Verification is advisory — completion stands.
    }
    try {
      await this.detectDuplicateContent(d)
    } catch {
      // Hashing is advisory.
    }
    try {
      this.suggestCleanRename(d)
    } catch {
      // Advisory.
    }
    try {
      this.suggestCategory(d)
    } catch {
      // Advisory.
    }
  }

  /**
   * v1.8: verify a completed GitHub release asset against the
   * publisher's SHA-256 digest. Match -> publisherVerified=true;
   * mismatch -> false (loud flag, file kept); no digest published ->
   * null with an honest outcome string.
   */
  async verifyPublisher(id: string): Promise<PublisherVerifyResult> {
    const d = this.downloads.get(id)
    if (!d) return { ok: false, outcome: 'not-found', publisherSha256: null, sha256: null }
    const ref = parseGithubReleaseUrl(d.url)
    if (!ref) return { ok: false, outcome: 'not-github', publisherSha256: null, sha256: null }
    if (d.status !== 'completed' || !existsSync(d.savePath)) {
      return { ok: false, outcome: 'not-completed', publisherSha256: null, sha256: null }
    }
    const assets = await this.fetchReleaseAssets(ref)
    if (!assets) {
      return { ok: false, outcome: 'fetch-failed', publisherSha256: null, sha256: null }
    }
    const digest = publisherSha256(assets, ref.asset)
    if (!digest) {
      d.publisherSha256 = null
      d.publisherVerified = null
      this.db.updateDownload(id, { publisherSha256: null, publisherVerified: null })
      this.emitStatus(id)
      return { ok: true, outcome: 'no-digest', publisherSha256: null, sha256: null }
    }
    let sha: string
    try {
      sha = (await sha256File(d.savePath)).toLowerCase()
    } catch {
      return { ok: false, outcome: 'read-failed', publisherSha256: digest, sha256: null }
    }
    const verified = sha === digest
    d.publisherSha256 = digest
    d.publisherVerified = verified
    d.sha256 = sha
    d.sha256CheckedAt = Date.now()
    this.db.updateDownload(id, {
      publisherSha256: digest,
      publisherVerified: verified,
      sha256: sha,
      sha256CheckedAt: d.sha256CheckedAt
    })
    this.emitStatus(id)
    if (!verified) {
      logMain('warn', `publisher digest MISMATCH for ${d.filename} — file kept, flagged`)
      this.emitToast({ key: 'toast.publisherMismatch', params: { filename: d.filename } })
    }
    return {
      ok: true,
      outcome: verified ? 'verified' : 'mismatch',
      publisherSha256: digest,
      sha256: sha
    }
  }

  /**
   * v1.8: perceptual duplicate detection — hash 3 frames of a
   * completed video and compare against earlier completed videos.
   * A near-identical hash flags "same content" (different encode /
   * resolution), which the URL/name duplicate checks cannot see.
   */
  private async detectDuplicateContent(d: DownloadInfo): Promise<void> {
    if (d.kind !== 'video') return
    const ext = d.filename.toLowerCase().split('.').pop() ?? ''
    if (!['mp4', 'mkv', 'webm', 'mov', 'avi', 'm4v', 'ts'].includes(ext)) return
    if (!existsSync(d.savePath)) return
    const ffmpeg = findBinary('ffmpeg', app.getAppPath(), process.resourcesPath)
    // ffprobe is not a bundled engine of its own — use the sibling of
    // ffmpeg when present; computeFrameHash works without it.
    let ffprobe: string | null = null
    if (ffmpeg) {
      const sibling = join(
        dirname(ffmpeg),
        process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe'
      )
      if (existsSync(sibling)) ffprobe = sibling
    }
    const hash = await computeFrameHash(ffmpeg, ffprobe, d.savePath)
    if (!hash) return
    d.frameHash = hash
    let duplicateOf: string | null = null
    for (const other of this.db.listFrameHashes(d.id)) {
      if (isDuplicateContent(hash, other.frameHash)) {
        duplicateOf = other.id
        break
      }
    }
    d.duplicateOfId = duplicateOf
    this.db.updateDownload(d.id, { frameHash: hash, duplicateOfId: duplicateOf })
    this.emitStatus(d.id)
    if (duplicateOf) {
      const orig = this.downloads.get(duplicateOf)
      this.emitToast({
        key: 'toast.duplicateContent',
        params: { filename: d.filename, original: orig?.filename ?? '' }
      })
    }
  }

  /** v1.8: clean-rename suggestion (or immediate apply when enabled). */
  private suggestCleanRename(d: DownloadInfo): void {
    const s = this.settings.get()
    const cleaned = cleanReleaseName(d.filename)
    if (!cleaned.changed) return
    if (s.autoRenameClean) {
      void this.applyCleanRename(d.id)
      return
    }
    d.suggestedName = cleaned.name
    this.db.updateDownload(d.id, { suggestedName: cleaned.name })
    this.emitStatus(d.id)
  }

  /**
   * v1.8: apply the clean rename to a completed download. The
   * original filename is kept for one-click undo. Never overwrites
   * an existing file — a collision resolves to "name (1)".
   */
  async applyCleanRename(id: string): Promise<{ ok: boolean; name?: string; error?: string }> {
    const d = this.downloads.get(id)
    if (!d || d.status !== 'completed') return { ok: false, error: 'not-completed' }
    const cleaned = cleanReleaseName(d.filename)
    if (!cleaned.changed && !d.suggestedName) return { ok: false, error: 'no-change' }
    const target = d.suggestedName ?? cleaned.name
    if (!existsSync(d.savePath)) return { ok: false, error: 'file-missing' }
    const dir = dirname(d.savePath)
    const nextPath = this.resolveUniqueSavePath(dir, target)
    try {
      renameSync(d.savePath, nextPath)
    } catch {
      return { ok: false, error: 'rename-failed' }
    }
    d.originalFilename = d.filename
    d.filename = basename(nextPath)
    d.savePath = nextPath
    d.suggestedName = null
    this.db.updateDownload(id, {
      filename: d.filename,
      savePath: d.savePath,
      originalFilename: d.originalFilename,
      suggestedName: null
    })
    this.emitStatus(id)
    return { ok: true, name: d.filename }
  }

  /** v1.8: undo a clean rename (restore the original filename). */
  async undoCleanRename(id: string): Promise<{ ok: boolean; error?: string }> {
    const d = this.downloads.get(id)
    if (!d || !d.originalFilename) return { ok: false, error: 'nothing-to-undo' }
    if (!existsSync(d.savePath)) return { ok: false, error: 'file-missing' }
    const dir = dirname(d.savePath)
    const nextPath = this.resolveUniqueSavePath(dir, d.originalFilename)
    try {
      renameSync(d.savePath, nextPath)
    } catch {
      return { ok: false, error: 'rename-failed' }
    }
    d.filename = basename(nextPath)
    d.savePath = nextPath
    d.originalFilename = null
    this.db.updateDownload(id, {
      filename: d.filename,
      savePath: d.savePath,
      originalFilename: null
    })
    this.emitStatus(id)
    return { ok: true }
  }

  /** v1.8: dismiss the rename suggestion without applying it. */
  dismissRenameSuggestion(id: string): boolean {
    const d = this.downloads.get(id)
    if (!d) return false
    d.suggestedName = null
    this.db.updateDownload(id, { suggestedName: null })
    this.emitStatus(id)
    return true
  }

  /**
   * v1.8: category auto-suggest — when the rules now classify the
   * finished file into a different category than the one it landed
   * in, offer the move (one-click accept in the drawer). Only
   * suggested, never moved silently.
   */
  private suggestCategory(d: DownloadInfo): void {
    const s = this.settings.get()
    const suggested = categorize({
      filename: d.filename,
      kind: d.kind,
      site: d.site,
      overrides: s.organizerOverrides
    })
    if (suggested === d.category || suggested === 'Others') return
    d.categorySuggested = suggested as DownloadCategory
    this.db.updateDownload(d.id, { categorySuggested: d.categorySuggested })
    this.emitStatus(d.id)
  }

  /** v1.8: accept the category suggestion (moves the file). */
  async acceptCategorySuggestion(id: string): Promise<boolean> {
    const d = this.downloads.get(id)
    if (!d || !d.categorySuggested) return false
    const target = d.categorySuggested
    d.categorySuggested = null
    this.db.updateDownload(id, { categorySuggested: null })
    const res = await this.moveToCategory([id], target, true)
    return res.updated > 0
  }

  /** v1.8: dismiss the category suggestion. */
  dismissCategorySuggestion(id: string): boolean {
    const d = this.downloads.get(id)
    if (!d) return false
    d.categorySuggested = null
    this.db.updateDownload(id, { categorySuggested: null })
    this.emitStatus(id)
    return true
  }

  // ---------------------------------------------------------------
  // v1.8: AI batch rules (Add-dialog IPC surface).
  // ---------------------------------------------------------------

  /**
   * Parse a natural-language rule. Deterministic local grammar
   * first; when fragments remain unparsed and the user enabled
   * model refinement, a model (local first, else Gemini with the
   * user's key) fills the gaps.
   */
  async parseRule(text: string): Promise<BatchRule> {
    const local = parseBatchRule(text.slice(0, 2000))
    const s = this.settings.get()
    if (!s.aiRulesUseModel || local.unparsed.length === 0) return local
    const geminiApiKey =
      this.tokenCrypto && s.geminiApiKeyEncrypted
        ? loadSecret(this.settings, this.tokenCrypto, GEMINI_KEY_KEYS)
        : s.geminiApiKey
    return refineRuleWithModel(text, local, {
      localModel: {
        enabled: s.localModelEnabled,
        provider: s.localModelProvider,
        endpoint: s.localModelEndpoint,
        model: s.localModelName
      },
      geminiApiKey
    })
  }

  /** Judge list items against a parsed rule (Add-dialog draft ticks). */
  applyRule(rule: BatchRule, items: RuleItem[]): RuleVerdict[] {
    return applyBatchRule(rule, items.slice(0, 2000))
  }

  // ---------------------------------------------------------------
  // v1.8: RPC queue port (aria2-compatible JSON-RPC surface).
  // ---------------------------------------------------------------

  /**
   * aria2 GIDs are 16 hex chars; DOVIRA ids are UUIDs. Map id -> gid
   * deterministically (SHA-256 prefix) so aria2 clients that validate
   * the gid shape work; resolution accepts either form.
   */
  private rpcGid(id: string): string {
    return createHash('sha256').update(id).digest('hex').slice(0, 16)
  }

  private rpcResolve(gid: string): DownloadInfo | undefined {
    const direct = this.downloads.get(gid)
    if (direct) return direct
    for (const d of this.downloads.values()) {
      if (this.rpcGid(d.id) === gid) return d
    }
    return undefined
  }

  private rpcShape(d: DownloadInfo): RpcStatusShape {
    const status: RpcStatusShape['status'] =
      d.status === 'downloading' || d.status === 'processing' || d.status === 'fetching_info'
        ? 'active'
        : d.status === 'queued'
          ? 'waiting'
          : d.status === 'paused'
            ? 'paused'
            : d.status === 'completed'
              ? 'complete'
              : d.status === 'failed'
                ? 'error'
                : 'removed'
    return {
      gid: this.rpcGid(d.id),
      status,
      totalLength: d.totalBytes,
      completedLength: d.doneBytes,
      downloadSpeed: d.speedBps,
      files: [{ path: d.savePath, length: d.totalBytes }],
      ...(d.errorMessage ? { errorMessage: d.errorMessage } : {})
    }
  }

  /** The port the RPC server dispatches onto. */
  rpcPort(): RpcQueuePort {
    return {
      addUri: async (uris: string[], options: RpcAddOptions): Promise<string> => {
        const s = this.settings.get()
        const res = await this.add(uris[0], options.dir || s.downloadDir, {
          filename: options.out,
          connections: options.connections,
          mirrors: uris.slice(1)
        })
        if (!res.ok || !res.id) throw new Error(res.error ?? 'add failed')
        return this.rpcGid(res.id)
      },
      tellStatus: (gid: string): RpcStatusShape | null => {
        const d = this.rpcResolve(gid)
        return d ? this.rpcShape(d) : null
      },
      listActive: (): RpcStatusShape[] =>
        [...this.downloads.values()]
          .filter((d) => ['downloading', 'processing', 'fetching_info'].includes(d.status))
          .map((d) => this.rpcShape(d)),
      listWaiting: (): RpcStatusShape[] =>
        [...this.downloads.values()]
          .filter((d) => d.status === 'queued' || d.status === 'paused')
          .map((d) => this.rpcShape(d)),
      pause: (gid: string): boolean => {
        const d = this.rpcResolve(gid)
        if (!d) return false
        void this.pause(d.id)
        return true
      },
      unpause: (gid: string): boolean => {
        const d = this.rpcResolve(gid)
        if (!d) return false
        void this.resume(d.id)
        return true
      },
      remove: (gid: string): boolean => {
        const d = this.rpcResolve(gid)
        if (!d) return false
        void this.remove(d.id, false)
        return true
      },
      pauseAll: (): void => {
        for (const d of [...this.downloads.values()]) {
          if (d.status === 'downloading') void this.pause(d.id)
        }
      },
      unpauseAll: (): void => {
        for (const d of [...this.downloads.values()]) {
          if (d.status === 'paused') void this.resume(d.id)
        }
      },
      globalStat: () => {
        let downloadSpeed = 0
        let numActive = 0
        let numWaiting = 0
        let numStopped = 0
        for (const d of this.downloads.values()) {
          if (d.status === 'downloading') {
            numActive++
            downloadSpeed += d.speedBps
          } else if (d.status === 'queued' || d.status === 'paused') numWaiting++
          else if (['completed', 'failed', 'cancelled'].includes(d.status)) numStopped++
        }
        return { downloadSpeed, numActive, numWaiting, numStopped }
      }
    }
  }

  /** v1.7: delete deselected torrent files aria2 materialized. */
  private removeDeselectedTorrentFiles(d: DownloadInfo): void {
    const selected = new Set(d.torrentSelected)
    const rep = d.torrentFiles.find((f) => selected.has(f.index)) ?? d.torrentFiles[0]
    if (!rep) return
    const saveFwd = d.savePath.replaceAll('\\', '/')
    const suffix = `/${rep.path}`
    const dlDir = saveFwd.endsWith(suffix) ? saveFwd.slice(0, -suffix.length) : dirname(d.savePath)
    for (const f of d.torrentFiles) {
      if (selected.has(f.index)) continue
      const p = join(dlDir, ...f.path.split('/'))
      try {
        if (!existsSync(p)) continue
        if (statSync(p).mtimeMs < d.createdAt - 5000) continue
        unlinkSync(p)
      } catch {
        // Locked or already gone — completion still stands.
      }
    }
  }

  /**
   * Security: after a download completes, tag the file with the
   * Mark-of-the-Web and scan it with Windows Defender. Fire-and-forget —
   * the download is already complete; a threat only warns (toast + log),
   * it never fails or deletes the download.
   */
  private async runPostDownloadSecurity(d: DownloadInfo): Promise<void> {
    try {
      const { motwApplied, scan } = await applyPostDownloadSecurity(d.savePath, findMpCmdRun())
      if (scan === 'threat') {
        logMain(
          'warn',
          `defender: threat found in ${d.filename} — file left in place, delete it if untrusted`
        )
        this.emitToast({ key: 'toast.defenderThreat', params: { filename: d.filename } })
      } else {
        logMain(
          'info',
          `post-download security: ${d.filename} motw=${motwApplied} defender=${scan}`
        )
      }
    } catch (err) {
      logMain('error', `post-download security failed: ${(err as Error).message}`)
    }
  }

  private async handleError(
    id: string,
    raw: string,
    codeOverride?: string,
    aria2Code?: string | null
  ): Promise<void> {
    const d = this.downloads.get(id)
    if (!d) return
    this.active.delete(id)
    // v1.6: the taxonomy decides what the failure means — category,
    // UI code, and whether an automatic retry can ever help.
    const classified = classifyDownloadError({ raw, aria2Code, codeOverride })
    // A resume-state mismatch is a user decision, never an auto-retry.
    if (classified.code === 'resume-state-mismatch') {
      this.fail(d, classified.code, raw)
      return
    }
    // v1.6: aria2 found the target path taken (errorCode 13 — a file
    // appeared between add and start). That is a name conflict, not a
    // failure: park the row in the conflict queue for the dialog.
    if (classified.category === 'name-conflict') {
      d.nameConflict = true
      d.status = 'queued'
      d.speedBps = 0
      d.etaSeconds = null
      d.errorCode = null
      d.errorMessage = null
      this.refreshConflictInfo(d)
      this.db.updateDownload(id, {
        status: 'queued',
        nameConflict: true,
        errorCode: null,
        errorMessage: null
      })
      this.emitStatus(id)
      this.emitToast({ key: 'toast.nameConflict', params: { filename: d.filename } })
      void this.pump()
      return
    }
    // Phase 7: Smart Download — network failures feed the classifier.
    if (classified.code === 'network' || classified.code === 'timeout') {
      this.adaptive.noteFailure()
    }
    // v1.6: permanent failures (404/410/403, disk full, DRM, ...) fail
    // immediately — retrying the same request cannot succeed and only
    // delays the useful message + suggested action.
    if (classified.permanent) {
      this.fail(d, classified.code, raw)
      return
    }
    const retries = this.retryCount.get(id) ?? 0
    const maxRetry = this.settings.get().autoRetry
    if (retries < maxRetry) {
      this.retryCount.set(id, retries + 1)
      d.retryCount = retries + 1
      d.status = 'queued'
      d.speedBps = 0
      d.etaSeconds = null
      this.db.updateDownload(id, { status: 'queued' })
      this.emitStatus(id)
      this.emitToast({ key: 'toast.retrying', params: { n: retries + 1, max: maxRetry } })
      // Phase 7: retry gaps stretch when the network is slow/unstable.
      const delays = this.settings.get().smartDownload
        ? this.adaptive.retryDelaysMs()
        : RETRY_DELAYS_MS
      const delay = delays[Math.min(retries, delays.length - 1)]
      setTimeout(() => void this.pump(), delay)
      return
    }
    this.fail(d, classified.code, raw)
  }

  private fail(d: DownloadInfo, code: string, raw: string): void {
    this.active.delete(d.id)
    d.status = 'failed'
    d.speedBps = 0
    d.etaSeconds = null
    d.connections = 0
    d.seeders = 0
    d.peers = 0
    d.leechers = 0
    d.uploadSpeedBps = 0
    d.topPeerDownBps = 0
    d.topPeerUpBps = 0
    d.errorCode = code
    d.errorMessage = raw ? raw.slice(0, 300) : null
    this.db.updateDownload(d.id, {
      status: 'failed',
      errorCode: code,
      errorMessage: d.errorMessage
    })
    this.emitStatus(d.id)
    // v1.8: failed downloads still consumed data — flush + webhook.
    this.flushUsage()
    this.gateOverrides.delete(d.id)
    d.budgetPaused = false
    this.fireWebhook(d, 'download.failed')
    void this.pump()
  }

  private async handleAria2Death(): Promise<void> {
    if (this.shutDown) return
    const wasDownloading = [...this.downloads.values()].filter(
      (d) => d.status === 'downloading' && d.engine === 'aria2'
    )
    this.active.clear()
    this.stopPoller()
    for (const d of wasDownloading) {
      d.status = 'queued'
      this.db.updateDownload(d.id, { status: 'queued' })
      this.emitStatus(d.id)
    }
    this.aria2Restarts++
    if (this.aria2Restarts > MAX_ARIA2_RESTARTS) {
      for (const d of wasDownloading) {
        d.status = 'paused'
        this.db.updateDownload(d.id, { status: 'paused' })
        this.emitStatus(d.id)
      }
      this.emitToast({ key: 'toast.engineDied' })
      return
    }
    await new Promise((r) => setTimeout(r, 2000))
    // Phase 6: without aria2 there is nothing to restart — and this
    // handler is only wired when aria2 exists, so this is a guard only.
    const aria2 = this.aria2
    if (!aria2) return
    try {
      await aria2.start()
      this.aria2Restarts = 0
      await this.pump()
    } catch {
      void this.handleAria2Death()
    }
  }

  private deletePartialFiles(d: DownloadInfo): void {
    const paths = [d.savePath, `${d.savePath}.aria2`, ...ytdlpPartFiles(d.savePath)]
    for (const p of paths) {
      try {
        if (existsSync(p)) unlinkSync(p)
      } catch {
        // Best effort — a locked file stays until the next attempt.
      }
    }
  }

  private deleteYtDlpPartials(savePath: string): void {
    for (const p of ytdlpPartFiles(savePath)) {
      try {
        if (existsSync(p)) unlinkSync(p)
      } catch {
        // Best effort.
      }
    }
  }

  private emitProgress(d: DownloadInfo): void {
    const payload: ProgressEvent = {
      id: d.id,
      doneBytes: d.doneBytes,
      totalBytes: d.totalBytes,
      speedBps: d.speedBps,
      etaSeconds: d.etaSeconds,
      status: d.status,
      networkClass: this.adaptive.classify(),
      pieceBitfield: d.pieceBitfield,
      numPieces: d.numPieces,
      pieceLength: d.pieceLength,
      connections: d.connections,
      seeders: d.seeders,
      peers: d.peers,
      leechers: d.leechers,
      uploadBytes: d.uploadBytes,
      uploadSpeedBps: d.uploadSpeedBps,
      ratio: d.ratio,
      dhtEnabled: d.dhtEnabled,
      topPeerDownBps: d.topPeerDownBps,
      topPeerUpBps: d.topPeerUpBps,
      torrentSelectionPending: d.torrentSelectionPending,
      torrentFiles: d.torrentFiles,
      torrentSelected: d.torrentSelected,
      torrentPriorities: d.torrentPriorities,
      torrentSelectionExpanded: d.torrentSelectionExpanded
    }
    this.emit('progress', payload)
  }

  private emitStatus(id: string): void {
    const d = this.downloads.get(id)
    if (!d) return
    const payload: StatusEvent = {
      id: d.id,
      status: d.status,
      errorCode: d.errorCode,
      errorMessage: d.errorMessage,
      networkClass: this.adaptive.classify(),
      // v1.6: conflict state rides along so the dialog opens live.
      nameConflict: d.nameConflict,
      conflictExistingSize: d.conflictExistingSize,
      conflictExistingAt: d.conflictExistingAt,
      conflictOwnedLive: d.conflictOwnedLive,
      torrentSelectionPending: d.torrentSelectionPending,
      torrentFiles: d.torrentFiles,
      torrentSelected: d.torrentSelected,
      torrentPriorities: d.torrentPriorities,
      torrentSelectionExpanded: d.torrentSelectionExpanded
    }
    this.emit('status', payload)
  }

  private emitToast(t: ToastEvent): void {
    this.emit('toast', t)
  }
}
