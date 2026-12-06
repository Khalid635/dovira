import type { NetworkClass } from './smart/adaptive.ts'
import type { NamePresetId } from './smart/namePresets.ts'

export type { NetworkClass }

export type DownloadStatus =
  | 'queued'
  | 'fetching_info'
  | 'downloading'
  | 'paused'
  | 'processing'
  | 'completed'
  | 'failed'
  | 'cancelled'

export type DownloadKind = 'file' | 'video' | 'audio'

/** v1.5: organizer categories (mirrors smart/categorize.ts CATEGORIES). */
export type DownloadCategory =
  'Video' | 'Music' | 'Documents' | 'Archives' | 'Programs' | 'Images' | 'Others'

/** v1.5: accent picker choices. 'green' is the DOVIRA brand default. */
export type AccentId = 'green' | 'blue' | 'violet' | 'orange' | 'pink' | 'system'

export interface DownloadInfo {
  id: string
  url: string
  title: string | null
  filename: string
  savePath: string
  kind: DownloadKind
  formatLabel: string | null
  status: DownloadStatus
  totalBytes: number
  doneBytes: number
  /** Runtime only — not persisted. */
  speedBps: number
  /** Runtime only — not persisted. Seconds remaining, null when unknown. */
  etaSeconds: number | null
  errorCode: string | null
  errorMessage: string | null
  thumbnailUrl: string | null
  site: string | null
  createdAt: number
  startedAt: number | null
  completedAt: number | null
  /** 'aria2' for plain files, 'ytdlp' for video/audio. */
  engine: 'aria2' | 'ytdlp'
  /** Exact yt-dlp format selector used for this download (resume reuses it). */
  formatString: string | null
  /** yt-dlp format id (needed to re-download with the same format). */
  formatId: string | null
  /** JSON: { partExists, ytdlExists, lastArgs, subtitles, subLang, embedThumbnail } */
  ytdlpState: string | null
  /** Phase 3: queue position (lower = starts first). Display order is unchanged. */
  sortOrder: number
  /**
   * Next-level: user-pinned — pinned rows start before every unpinned
   * one (pump sorts pinned first). Persisted (DB migration v5).
   */
  pinned: boolean
  /**
   * Phase 7: per-download speed limit in KB/s. 0 = use the global
   * settings.speedLimitKBps. Persisted (DB migration v4).
   */
  speedLimitKBps: number
  /** v1.5: organizer category (persisted; drives the category filter). */
  category: DownloadCategory
  /** v1.5: SHA-256 of the completed file, once the user verifies it. */
  sha256: string | null
  sha256CheckedAt: number | null
  /**
   * v1.6: a file already sits at savePath and the user has not yet
   * chosen overwrite / rename / skip. The row waits in 'queued' —
   * the pump skips it — until the conflict dialog resolves it.
   * Persisted (DB migration v7) so the choice survives a restart.
   */
  nameConflict: boolean
  /** v1.6: size of the file already at savePath (conflict dialog). */
  conflictExistingSize: number | null
  /** v1.6: mtime of the file already at savePath (conflict dialog). */
  conflictExistingAt: number | null
  /**
   * v1.6: true when another live (non-terminal) download owns
   * savePath — overwrite is then refused, rename/skip only.
   * Runtime-computed, not persisted.
   */
  conflictOwnedLive: boolean
  /**
   * v1.6: per-task connection tuner (aria2 split). 0 = auto (Smart
   * Download / Settings value). Persisted (DB migration v7).
   */
  connectionsOverride: number
  /** Runtime only: aria2 hex piece bitfield (bit i = piece i downloaded). */
  pieceBitfield: string | null
  /** Runtime only: aria2 piece count / piece size / live connections. */
  numPieces: number
  pieceLength: number
  connections: number
  /** Runtime only: torrent seeders currently connected (aria2 numSeeders). */
  seeders: number
  /** Runtime only: auto-retries used so far this session. */
  retryCount: number
  /**
   * v1.7: torrent metadata is ready and the row waits for the user's
   * file selection. The pump skips it (like nameConflict) until the
   * selection dialog confirms. Persisted (DB migration v8).
   */
  torrentSelectionPending: boolean
  /** v1.7: torrent file list from metadata (persisted as JSON). */
  torrentFiles: TorrentFileInfo[]
  /** v1.7: selected 1-based aria2 file indexes (persisted). */
  torrentSelected: number[]
  /** v1.7: per-index priority ('high' fetches first, staged). */
  torrentPriorities: Record<string, TorrentPriority>
  /** v1.7: staged priority widened to every selected file. */
  torrentSelectionExpanded: boolean
  /** Runtime only: swarm detail (aria2 tellStatus + getPeers). */
  peers: number
  leechers: number
  uploadBytes: number
  uploadSpeedBps: number
  /** Upload/download ratio (0 until both sides moved bytes). */
  ratio: number
  /** DHT enabled per aria2 global options; null = unknown yet. */
  dhtEnabled: boolean | null
  /** Fastest connected peer's down/up speed (getPeers summary). */
  topPeerDownBps: number
  topPeerUpBps: number
  /**
   * v1.8: the source host is local (LAN/private IP/localhost or a
   * user-listed local mirror host) — shows the Local badge and, when
   * the exemption is on, does not count against the data budget.
   * Persisted (DB migration v9).
   */
  isLocal: boolean
  /** v1.8: publisher SHA-256 from the GitHub release (null = none known). */
  publisherSha256: string | null
  /**
   * v1.8: publisher verification outcome — null = not checked / no
   * digest published, true = file matches the publisher digest,
   * false = MISMATCH (kept but flagged, never auto-deleted).
   */
  publisherVerified: boolean | null
  /** v1.8: perceptual frame hash (hex) for video duplicate detection. */
  frameHash: string | null
  /** v1.8: id of a completed download this file perceptually duplicates. */
  duplicateOfId: string | null
  /** v1.8: filename before a clean-rename was applied (undo target). */
  originalFilename: string | null
  /** v1.8: clean-rename suggestion awaiting the user's Apply. */
  suggestedName: string | null
  /** v1.8: category suggestion awaiting the user's Accept. */
  categorySuggested: DownloadCategory | null
  /**
   * Runtime only: the budget gate paused this download (monthly
   * budget exhausted or night cap reached) — it auto-resumes when
   * the gate opens. User-paused rows never carry this flag.
   */
  budgetPaused: boolean
  // ---------------------------------------------------------------
  // v1.9 (LAN hostel cache): fetch this download from a paired LAN
  // peer instead of the internet. Persisted (DB migration v10) so a
  // paused LAN fetch resumes from the peer after a restart.
  // ---------------------------------------------------------------
  /** Paired peer instance id serving this download (null = internet). */
  lanPeerId: string | null
  /** Peer display name at offer time (card/drawer label). */
  lanPeerName: string | null
  /** Expected SHA-256 for a single-file LAN fetch (verified on arrival). */
  lanHash: string | null
  /** Per-file LAN fetch plan for torrents (path + size + expected SHA). */
  lanFiles: LanFetchFile[]
  /** Torrent infohash (hex) once metadata is known — the LAN index key. */
  torrentInfoHash: string | null
  // ---------------------------------------------------------------
  // v2.0 (Study pack): course membership for downloads added as
  // part of a course. Persisted (DB migration v11). All null for
  // ordinary downloads — and for every download while Study mode
  // has never been used.
  // ---------------------------------------------------------------
  /** Course this download belongs to (null = not a course download). */
  courseId: string | null
  /** Module/week folder label inside the course (e.g. "Week 03"). */
  courseModule: string | null
  /** 1-based position inside the course playlist. */
  courseIndex: number | null
}

/** v1.9: one file of a LAN fetch plan (torrent multi-file fetch). */
export interface LanFetchFile {
  /** Torrent-relative path (forward slashes, includes the root folder). */
  path: string
  size: number
  /** Expected SHA-256 from the peer's index. */
  sha256: string
}

/** v1.7: one file inside a torrent (aria2 1-based index). */
export interface TorrentFileInfo {
  index: number
  path: string
  length: number
  completedLength: number
}

export type TorrentPriority = 'normal' | 'high'

export type CookieBrowser = 'none' | 'chrome' | 'edge' | 'firefox' | 'brave'
export type SchedulerAction = 'none' | 'shutdown' | 'sleep'

export interface Settings {
  downloadDir: string
  maxConcurrent: number
  /** KB/s, 0 = unlimited. */
  speedLimitKBps: number
  autoRetry: number
  connectionsPerDownload: number
  language: 'en' | 'bn'
  theme: 'dark' | 'light' | 'system'
  /** v1.5: accent color family. Brand green is the default in both themes. */
  accent: AccentId
  /** v0.7.0: one-time flag — flips a stored 'dark' theme to the new Mint light default once. */
  themeMigrated070: boolean
  /** Default video quality cap: '2160' | '1440' | '1080' | '720' | '480' | '360'. */
  defaultVideoQuality: string
  videoContainer: 'mp4' | 'mkv'
  defaultAudioBitrate: '320' | '192' | '128'
  subtitleLang: string
  engineAutoUpdate: boolean
  /** One-time flag — flips an untouched (never toggled) engineAutoUpdate to the new ON default once. */
  engineAutoUpdateMigrated: boolean
  /** Phase 3: which browser yt-dlp should read cookies from ('none' = no cookies). */
  cookieBrowser: CookieBrowser
  /** Phase 3: path to a cookies.txt file (used only when cookieBrowser is 'none'). */
  cookiesFile: string | null
  /** Phase 3: closing the window hides it to the tray instead of quitting. */
  minimizeToTray: boolean
  /** Phase 3: proxy URL for downloads (http://, https://, socks5:// or socks5h://). Empty = no proxy. */
  proxyUrl: string
  /** Phase 3: timed queue start. */
  schedulerEnabled: boolean
  schedulerTime: string
  schedulerAction: SchedulerAction
  /** Phase 3: ISO date (YYYY-MM-DD) of the last day the scheduler fired. Null = never. */
  lastSchedulerRun: string | null
  /** Phase 3: clipboard watch (AI Link Detection) — OFF by default. */
  clipboardWatch: boolean
  /** Phase 4: skip videos already downloaded (yt-dlp --download-archive). */
  playlistSkipDownloaded: boolean
  /** Phase 4: embed title/artist metadata by default (video + audio). */
  embedMetadataDefault: boolean
  /** Phase 5: the Local API token the browser extension pairs with. Empty = not generated yet. */
  extensionToken: string
  /**
   * Security: the Local API token, encrypted with safeStorage
   * (DPAPI / Keychain / libsecret). Base64 ciphertext; empty = not stored
   * encrypted yet (legacy plaintext extensionToken still applies).
   */
  extensionTokenEncrypted: string
  /** Phase 6: check for app updates automatically after startup. */
  appUpdateCheck: boolean
  /** Phase 6: download an available app update without asking first. */
  appUpdateAutoDownload: boolean
  /** Phase 7 (v1.0): AI File Organizer — sort downloads into category folders. */
  smartOrganizer: boolean
  /** Phase 7: folder name per category (user-editable). Keys are Category names. */
  organizerFolders: Record<string, string>
  /** Phase 7: user extension→category overrides, e.g. { "epub": "Documents" }. */
  organizerOverrides: Record<string, string>
  /** Phase 7: Smart filenames — strip junk tags, apply the name template. */
  smartNaming: boolean
  /** Phase 7: filename template, e.g. "{title} [{height}p]". */
  nameTemplate: string
  /** Filename style preset (Settings > Smart) — sets nameTemplate. 'custom' = hand-edited. */
  nameTemplatePreset: NamePresetId
  /** Phase 7: Duplicate Detection — warn when the file/URL was downloaded before. */
  smartDuplicates: boolean
  /** Phase 7: Smart Download — adapt aria2 connections / yt-dlp fragments to measured speed. */
  smartDownload: boolean
  /** Phase 7: local-model hook (Ollama / LM Studio) — default OFF, no bundled model. */
  localModelEnabled: boolean
  localModelProvider: 'ollama' | 'lmstudio'
  localModelEndpoint: string
  localModelName: string
  /** AI Assistant (post-v1.0, v1.1.0): chat panel in the sidebar. Default ON. */
  assistantEnabled: boolean
  /** AI Assistant: send unmatched questions to the local model (Ollama/LM Studio). Default OFF. */
  assistantLocalModel: boolean
  /** v1.2.0: first-run setup wizard completed. False = the wizard shows on launch. */
  setupCompleted: boolean
  /** v1.2.0: browser extension floating download button (default ON). */
  extensionFloatingButton: boolean
  /** v1.2.0: browser extension intercepts browser downloads (default OFF). */
  extensionIntercept: boolean
  /** Next-level: AI auto quality pick — best quality up to the default cap (default ON). */
  autoQuality: boolean
  /** Next-level: AI auto subtitles pick — best available subtitles (default OFF). */
  autoSubtitles: boolean
  /**
   * v1.6: race GitHub/HuggingFace downloads against mirror templates
   * (fastest validated candidate wins, the rest become aria2
   * fallbacks). With no templates configured this is original-only.
   */
  mirrorRaceEnabled: boolean
  /**
   * v1.6: user mirror URL templates with {url} / {urlEncoded}
   * placeholders, e.g. "https://mirror.example/{url}". Empty by
   * default — DOVIRA ships no built-in third-party proxy list.
   */
  mirrorTemplates: string[]
  /**
   * v1.6: yt-dlp browser TLS impersonation (--impersonate). Applies
   * only when the bundled yt-dlp reports curl_cffi targets.
   */
  ytdlpImpersonate: boolean
  /**
   * v1.7: start torrents immediately with every file selected instead
   * of opening the file-selection dialog. Default OFF — the dialog is
   * the point of the batch.
   */
  torrentStartImmediately: boolean
  // ---------------------------------------------------------------
  // v1.8 (Signature core): data-cost intelligence.
  // ---------------------------------------------------------------
  /** Taka per GB of mobile data. 0 = cost display off. */
  dataRatePerGb: number
  /** Monthly data budget in GB (metered bytes only). 0 = no budget. */
  monthlyBudgetGb: number
  /** Night-window scheduler: queue only runs inside the window. */
  nightWindowEnabled: boolean
  /** Window start "HH:MM" (local time). */
  nightWindowStart: string
  /** Window end "HH:MM" (local time, may be past midnight). */
  nightWindowEnd: string
  /** Per-night cap in GB inside the window. 0 = no cap. */
  nightCapGb: number
  /** Extra hostnames treated as local/BDIX (suffix match). */
  localHosts: string[]
  /** Local-route downloads don't count against budget/night cap. */
  localExemptFromBudget: boolean
  // ---------------------------------------------------------------
  // v1.8: AI batch rules + post-download intelligence.
  // ---------------------------------------------------------------
  /** Natural-language rule input in the Add dialog (local parser). */
  aiRulesEnabled: boolean
  /**
   * Refine rule parsing with a model when the local parser leaves
   * text unparsed: the local model (Ollama/LM Studio) when enabled,
   * else Gemini with the user's own key. Default OFF.
   */
  aiRulesUseModel: boolean
  /** Gemini API key, safeStorage-encrypted (base64). Never logged. */
  geminiApiKeyEncrypted: string
  /** Gemini API key legacy plaintext (only when OS encryption unavailable). */
  geminiApiKey: string
  /** Apply the clean-rename automatically at completion (undo stays). */
  autoRenameClean: boolean
  /** Auto-verify GitHub release assets against the publisher digest. */
  publisherVerify: boolean
  // ---------------------------------------------------------------
  // v1.8: RPC / CLI / webhook automation.
  // ---------------------------------------------------------------
  /** aria2-compatible JSON-RPC server (localhost). Default OFF. */
  rpcEnabled: boolean
  /** Bind the RPC server on the LAN too (0.0.0.0). Default OFF — warned. */
  rpcLanEnabled: boolean
  /** RPC token, safeStorage-encrypted (base64). Empty = not generated. */
  rpcTokenEncrypted: string
  /** RPC token legacy plaintext (only when OS encryption unavailable). */
  rpcToken: string
  /** POST a JSON event on download complete/fail. Default OFF. */
  webhookEnabled: boolean
  /** Webhook target URL (http/https). Empty = unset. */
  webhookUrl: string
  // ---------------------------------------------------------------
  // v1.9 (LAN hostel cache): share completed downloads with paired
  // DOVIRA instances on the same LAN. Everything is OFF by default:
  // with sharing off, DOVIRA never announces itself on the network
  // and no LAN port is open.
  // ---------------------------------------------------------------
  /** Master switch for LAN sharing (discovery + server). Default OFF. */
  lanSharingEnabled: boolean
  /** This instance's stable random id (generated once, never a name/email). */
  lanInstanceId: string
  /** Name shown to LAN peers. Empty = "DOVIRA-PC-XXXX" from the id. */
  lanDisplayName: string
  /**
   * Index privacy: 'hash' (default) = peers can only ask "do you
   * have hash X?" — file names are never revealed. 'browse' =
   * paired peers may list shared file names (explicit opt-in).
   */
  lanPrivacyMode: 'hash' | 'browse'
  /** Auto-disable sharing after N minutes (0 = stay on until turned off). */
  lanAutoOffMinutes: number
  /** LAN server port (auto-increments on conflict). */
  lanPort: number
  /** Upload cap for LAN serving in KB/s. 0 = unlimited. */
  lanSpeedCapKBps: number
  /** Manual peers "host:port" (AP-isolation fallback when mDNS fails). */
  lanManualPeers: string[]
  // ---------------------------------------------------------------
  // v2.0 (Study pack): an OPTIONAL module for students — course
  // folders, Bangla subtitle translation, transcript clip search,
  // notes skeletons, Anki export. Default OFF; while off, no Study
  // UI exists anywhere and no study work runs. The toggle itself
  // lives in Settings > Study.
  // ---------------------------------------------------------------
  /** Master switch for the Study pack. Default OFF. */
  studyModeEnabled: boolean
  /** Translate course subtitles to Bangla (needs a provider below). */
  studyTranslateBn: boolean
  /**
   * Translation provider: 'auto' = local model (Ollama/LM Studio)
   * when enabled, else Gemini with the user's own key. 'gemini' /
   * 'ollama' force one path. No provider = translation explains
   * itself in the UI; nothing is ever faked.
   */
  studyTranslateProvider: 'auto' | 'gemini' | 'ollama'
  /** Preferred subtitle source language for course downloads. */
  studySubtitleLang: string
  /** Course video quality cap ('' = use defaultVideoQuality). */
  studyQuality: string
  /** Generate a notes skeleton (.notes.md) beside course videos. */
  studyNotesEnabled: boolean
  /** Allow Anki TSV export from notes/transcripts. */
  studyAnkiEnabled: boolean
  /** Seconds of padding added around a transcript clip match. */
  studyClipPaddingSec: number
}

/** v2.0: one planned course entry (a playlist video + its folder). */
export interface CoursePlanEntry {
  /** 1-based position in the playlist. */
  index: number
  videoId: string
  title: string
  url: string
  duration: number | null
  thumbnail: string | null
  /** Module/week label parsed from the title (null = ungrouped). */
  moduleLabel: string | null
  /** Folder name inside the course folder ('' = course root). */
  folder: string
  /** Planned file name (sanitized, index-prefixed). */
  filename: string
}

/** v2.0: a playlist organized into a course (preview + persisted plan). */
export interface CoursePlan {
  url: string
  title: string
  uploader: string | null
  /** Course folder name under the download dir. */
  folder: string
  entries: CoursePlanEntry[]
  /** Module labels in first-seen order ('' = root group). */
  modules: { label: string; folder: string; count: number }[]
}

/** v2.0: a saved course with live progress derived from downloads. */
export interface CourseInfo {
  id: string
  url: string
  title: string
  uploader: string | null
  folder: string
  quality: string
  subtitles: boolean
  createdAt: number
  total: number
  completed: number
  downloading: number
  failed: number
  /** Per-module progress (label '' = course root group). */
  modules: { label: string; total: number; completed: number }[]
  /** Planned entries not yet added as downloads (resume adds these). */
  missing: number
}

/** v2.0: one transcript cue (subtitle line with timestamps). */
export interface TranscriptCue {
  start: number
  end: number
  text: string
}

/** v2.0: one transcript search hit with surrounding context. */
export interface TranscriptMatch {
  /** Index of the first matching cue. */
  cueIndex: number
  start: number
  end: number
  /** The matched text (joined cues). */
  text: string
  /** A little text before/after for orientation. */
  contextBefore: string
  contextAfter: string
}

/** v2.0: result of a transcript search (clip finder). */
export interface TranscriptSearchResult {
  ok: boolean
  /** 'study-off' | 'no-transcript' | 'fetch-failed' | 'invalid-url' */
  error?: string
  title?: string
  duration?: number | null
  /** Language of the transcript that was used. */
  lang?: string
  /** True when the transcript came from auto-generated captions. */
  auto?: boolean
  cueCount?: number
  matches: TranscriptMatch[]
}

/** v2.0: Study pack status for Settings + the Study page. */
export interface StudyStatus {
  enabled: boolean
  /** A translation provider is usable right now. */
  translateReady: boolean
  /** Which provider would run ('ollama' | 'gemini' | null). */
  translateProvider: 'ollama' | 'gemini' | null
  /** Why translation is unavailable (i18n key), null when ready. */
  translateBlocker: string | null
  courseCount: number
}

/** v2.0: one chapter marker from a video's metadata. */
export interface VideoChapter {
  start: number
  end: number | null
  title: string
}

/** v1.9: one LAN peer as the UI sees it (discovered and/or paired). */
export interface LanPeerInfo {
  instanceId: string
  displayName: string
  host: string
  port: number
  /** True once pairing completed (shared secret stored). */
  paired: boolean
  /** Seen recently (discovery/manual reachability). */
  online: boolean
  /** Added by hand (IP:port) rather than discovered via mDNS. */
  manual: boolean
  pairedAt: number | null
  lastSeenAt: number | null
}

/** v1.9: LAN sharing state for Settings + the status strip. */
export interface LanStatus {
  sharing: boolean
  /** Listening port while sharing (null = server not running). */
  port: number | null
  instanceId: string
  displayName: string
  /** Completed files currently in the shared index. */
  sharedCount: number
  peers: LanPeerInfo[]
  /** Epoch ms when the auto-off timer will disable sharing (null = none). */
  autoOffEndsAt: number | null
  /** A pairing handshake is waiting for this user's confirm/reject. */
  pendingPair: LanPairRequest | null
}

/** v1.9: an incoming (or outgoing) pairing handshake awaiting a decision. */
export interface LanPairRequest {
  instanceId: string
  displayName: string
  host: string
  port: number
  /** 6-digit code both sides must see identically. */
  sas: string
  /** 'incoming' = the peer asked us; 'outgoing' = we asked, confirm the code. */
  direction: 'incoming' | 'outgoing'
}

/** v1.9: a peer has the file a new download wants (Add-dialog chip). */
export interface LanOffer {
  peerId: string
  peerName: string
  /** Expected SHA-256 the fetch will verify against. */
  sha256: string
  size: number
}

/** v1.9: a peer can serve (some of) a torrent's selected files. */
export interface LanTorrentOffer {
  peerId: string
  peerName: string
  /** Files the peer confirmed, keyed by torrent-relative path. */
  files: LanFetchFile[]
  /** True when every selected file is covered. */
  complete: boolean
}

/** v1.9: one shared file in a peer's browse list. */
export interface LanBrowseEntry {
  sha256: string
  name: string
  size: number
  kind: DownloadKind
}

/** v1.9: an active QR share link for one completed download. */
export interface LanShareInfo {
  downloadId: string
  url: string
  /** PNG data URL of the QR code. */
  qrDataUrl: string
  expiresAt: number
  downloadCount: number
}

/** v1.8: data-budget state for the status strip + Settings meter. */
export interface BudgetStatus {
  /** Metered bytes downloaded in the current calendar month. */
  monthBytes: number
  /** Local-route bytes this month (shown separately, never budgeted). */
  monthLocalBytes: number
  /** Monthly budget in bytes (0 = no budget). */
  budgetBytes: number
  /** Night window configured + currently inside it. */
  nightEnabled: boolean
  inNightWindow: boolean
  /** Metered bytes downloaded in the current night window. */
  nightBytes: number
  /** Per-night cap in bytes (0 = no cap). */
  nightCapBytes: number
  /** Why the gate is holding downloads right now, null = open. */
  holdReason: 'outside-window' | 'budget-exhausted' | 'night-cap' | null
  /** Bytes downloaded during the last finished night window. */
  lastNightBytes: number
  /** Estimated month cost in taka at the configured rate (0 = rate off). */
  monthCostTaka: number
}

/** v1.8: one structured batch rule parsed from natural language. */
export interface BatchRule {
  /** Keep only this height (e.g. 720 for "only 720p"). */
  exactHeight: number | null
  maxHeight: number | null
  minHeight: number | null
  maxBytes: number | null
  minBytes: number | null
  /** Allowed container extensions (lowercase, no dot). Empty = any. */
  formats: string[]
  /** Container extensions to reject (lowercase, no dot). */
  excludeFormats: string[]
  /** Subtitle language wanted ('bn', 'en', '*' = any), null = no rule. */
  subtitleLang: string | null
  /** True when subtitles are required (not just preferred). */
  requireSubtitles: boolean
  /** Keep at most this many items. Null = no limit. */
  maxCount: number | null
  maxDurationSec: number | null
  minDurationSec: number | null
  audioOnly: boolean
  videoOnly: boolean
  /** Title must contain at least one (lowercase). Empty = no rule. */
  includeKeywords: string[]
  /** Title must contain none (lowercase). */
  excludeKeywords: string[]
  /** Rule fragments the parser could not understand (shown honestly). */
  unparsed: string[]
}

/** v1.8: per-item verdict when a BatchRule is applied to a list. */
export interface RuleVerdict {
  id: string
  match: boolean
  /** i18n keys explaining exclusions (empty when matched). */
  reasons: string[]
}

/** v1.8: RPC server status for Settings > Automation. */
export interface RpcStatus {
  running: boolean
  port: number | null
  /** The RPC token (shown so the user can configure tools). */
  token: string
  lanEnabled: boolean
}

/** v1.8: outcome of a publisher-digest verification. */
export interface PublisherVerifyResult {
  ok: boolean
  /** 'verified' | 'mismatch' | 'no-digest' | 'not-github' | 'fetch-failed' | 'read-failed' */
  outcome: string
  publisherSha256: string | null
  sha256: string | null
}

/** v1.6: yt-dlp impersonation support, shown in Settings > Engines. */
export interface ImpersonateStatus {
  /** True when the bundled yt-dlp offers at least one curl_cffi target. */
  supported: boolean
  /** Detected target names (e.g. "Chrome-136"). */
  targets: string[]
  /** The --impersonate value in effect, null when off/unsupported. */
  active: string | null
}

/** Phase 6: app auto-update state, shown in Settings > App updates. */
export type AppUpdateStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'not-available'
  | 'downloading'
  | 'downloaded'
  | 'verifying'
  | 'install-ready'
  | 'checksum-failed'
  | 'error'

export interface AppUpdateState {
  state: AppUpdateStatus
  /** Version of the update being handled (null when none). */
  version: string | null
  /** Download progress 0–100 (null when not downloading). */
  progress: number | null
  /**
   * Error detail: a short code for the checksum states
   * ('checksum-mismatch' | 'checksums-missing' |
   * 'checksums-unavailable') or the updater's message for 'error'.
   */
  error: string | null
}

/** Phase 3: the scheduler's current state, shown in Settings. */
export interface SchedulerStatus {
  enabled: boolean
  /** ISO timestamp of the next scheduled run, null when disabled. */
  nextRunAt: string | null
  /** ISO timestamp of the last run, null when never. */
  lastRunAt: string | null
}

/** Phase 3: the 60-second shutdown/sleep countdown, shown as a modal. */
export interface SchedulerCountdown {
  action: 'shutdown' | 'sleep'
  secondsLeft: number
}

export interface ProgressEvent {
  id: string
  doneBytes: number
  totalBytes: number
  speedBps: number
  etaSeconds: number | null
  status: DownloadStatus
  /** Issue #7: Smart Download network class at the time of this event. */
  networkClass?: NetworkClass
  /** v1.5: aria2 piece map + engine detail (aria2 rows only). */
  pieceBitfield?: string | null
  numPieces?: number
  pieceLength?: number
  connections?: number
  seeders?: number
  /** v1.7: swarm detail for torrent rows. */
  peers?: number
  leechers?: number
  uploadBytes?: number
  uploadSpeedBps?: number
  ratio?: number
  dhtEnabled?: boolean | null
  topPeerDownBps?: number
  topPeerUpBps?: number
  /** v1.7: torrent selection state rides along so the dialog opens live. */
  torrentSelectionPending?: boolean
  torrentFiles?: TorrentFileInfo[]
  torrentSelected?: number[]
  torrentPriorities?: Record<string, TorrentPriority>
  torrentSelectionExpanded?: boolean
}

/** v1.5: result of a user-triggered SHA-256 verification of a completed file. */
export interface FileChecksumResult {
  ok: boolean
  /** Computed SHA-256 (lowercase hex), null when it could not be computed. */
  sha256: string | null
  /** The expected hash the user pasted, normalized; null when none was given. */
  expected: string | null
  /** True/false when an expected hash was given; null otherwise. */
  matches: boolean | null
  checkedAt: number
  error?: string
}

export interface StatusEvent {
  id: string
  status: DownloadStatus
  errorCode?: string | null
  errorMessage?: string | null
  /** Issue #7: Smart Download network class at the time of this event. */
  networkClass?: NetworkClass
  /** v1.6: name-conflict state rides along so the dialog opens live. */
  nameConflict?: boolean
  conflictExistingSize?: number | null
  conflictExistingAt?: number | null
  conflictOwnedLive?: boolean
  /** v1.7: torrent selection state (dialog opens when pending flips true). */
  torrentSelectionPending?: boolean
  torrentFiles?: TorrentFileInfo[]
  torrentSelected?: number[]
  torrentPriorities?: Record<string, TorrentPriority>
  torrentSelectionExpanded?: boolean
  /** v1.9: LAN source state (badge + drawer label ride along). */
  lanPeerId?: string | null
  lanPeerName?: string | null
  lanHash?: string | null
  lanFiles?: LanFetchFile[]
  torrentInfoHash?: string | null
}

/** v1.6: the user's answer to a name conflict. */
export type NameConflictChoice = 'overwrite' | 'rename' | 'skip'

/** v1.6: outcome of a relink attempt (see util/relink.ts). */
export interface RelinkResult {
  ok: boolean
  /** 'relink-mismatch' | 'relink-unreachable' | 'invalid-url' | 'unsupported' | 'not-found' */
  error?: string
  verdict?: 'match' | 'unknown' | 'mismatch'
  probedSize?: number | null
  currentSize?: number | null
  probedName?: string | null
  /** True when the download resumed from its partial file. */
  resumed?: boolean
}

export interface ToastEvent {
  key: string
  params?: Record<string, string | number>
}

export interface AppInfo {
  version: string
  electronVersion: string
  chromeVersion: string
  nodeVersion: string
  aria2Version: string | null
  ytDlpVersion: string | null
  ffmpegVersion: string | null
  denoVersion: string | null
  downloadDir: string
  diskFreeBytes: number | null
}

export interface VideoFormat {
  id: string
  height: number | null
  /** v1.6: pixel width — ultrawide rows label as 2560×1080, not "1080p". */
  width: number | null
  ext: string
  filesize: number | null
  note: string | null
  combined: boolean
}

/**
 * Cobalt-inspired multi-media picker: one item of a multi-media post
 * (e.g. an Instagram carousel, an X post with several photos). Same
 * shape as PlaylistEntry — a single downloadable item with its own URL.
 */
export interface MediaItem {
  id: string
  title: string
  thumbnail: string | null
  url: string
  duration: number | null
}

export interface VideoInfo {
  url: string
  title: string
  thumbnail: string | null
  duration: number | null
  uploader: string | null
  site: string | null
  formats: VideoFormat[]
  /** Phase 4: true when the URL is a live stream (duration is null). */
  isLive: boolean
  /** Phase 4: languages with human-made subtitles (from the info JSON). */
  subtitleLangs: string[]
  /** Phase 4: languages with auto-generated captions. */
  autoCaptionLangs: string[]
  /** Phase 7: yt-dlp video id (for duplicate detection via remote_id). */
  videoId: string | null
  /** Phase 7: yt-dlp extractor key, e.g. "youtube". */
  extractor: string | null
  /** Phase 7: yt-dlp categories[0], e.g. "Music" — drives the organizer. */
  ytCategory: string | null
  /** v2.0: chapter markers (Study notes headings). Empty when none. */
  chapters: VideoChapter[]
  /** Multi-media picker: present when the URL resolves to several media items. */
  mediaItems?: MediaItem[]
}

/** Phase 4: one flat-playlist entry (no formats — quality is chosen once). */
export interface PlaylistEntry {
  id: string
  title: string
  duration: number | null
  url: string
  thumbnail: string | null
}

/** Phase 4: a playlist/channel, fetched with --flat-playlist -J. */
export interface PlaylistInfo {
  url: string
  title: string
  uploader: string | null
  entries: PlaylistEntry[]
}

/** A plain-file link: no video/audio tabs, just name + size + save path. */
export interface PlainFileInfo {
  /** v1.6: the effective (unwrapped) URL the HEAD answered for. */
  url: string
  filename: string
  size: number | null
  contentType: string | null
}

/**
 * Issue #1: the fetchInfo result — named so the in-memory cache
 * (src/main/util/fetchInfoCache.ts) can hold it.
 */
export interface FetchInfoResult {
  ok: boolean
  info?: VideoInfo
  plainFile?: PlainFileInfo
  playlist?: PlaylistInfo
  torrent?: { name: string; totalBytes?: number; fileCount?: number }
  error?: string
  /** v0.6.1: raw failure detail (yt-dlp stderr excerpt) — shown in the dialog. */
  errorDetail?: string
  /**
   * v1.6: the pasted URL was a wrapper (redirect param, shortener,
   * base64 scheme) — this is the original wrapper URL; the fetch ran
   * against the unwrapped target. The dialog shows the real link.
   */
  unwrappedFrom?: string
}

export interface AddOptions {
  url: string
  kind: 'video' | 'audio'
  formatId: string
  formatString: string
  qualityLabel: string
  subtitles: boolean
  subLang: string
  embedThumbnail: boolean
  savePath: string
  filename: string
  title: string | null
  thumbnailUrl: string | null
  /** Phase 4: clip bounds (HH:MM:SS or seconds), null = no clip. Video only. */
  clipStart?: string | null
  clipEnd?: string | null
  /** Phase 4: --embed-metadata (title/artist). */
  embedMetadata?: boolean
  /** Phase 4: subtitles destination — embed in the file, separate .srt, or both. */
  subMode?: 'embed' | 'file' | 'both'
  /** Phase 4: also take auto-generated captions when no manual subs exist. */
  autoSubs?: boolean
  /** Phase 4: download only the thumbnail (.jpg), no media. */
  thumbnailOnly?: boolean
  /** Next-level: live-stream recording — save the raw stream as .ts (no merge, no clip). */
  liveRecord?: boolean
  /** Phase 4: skip via --download-archive when the video was downloaded before. */
  useArchive?: boolean
  /** Phase 5: per-link network overrides from the browser extension. */
  extCookiesFile?: string | null
  userAgent?: string | null
  referer?: string | null
  /** Phase 7: yt-dlp video id + extractor (duplicate detection via remote_id). */
  videoId?: string | null
  extractor?: string | null
  /** Phase 7: chosen video height (smart filename template {height}). */
  height?: number | null
  /** Phase 7: uploader name (smart filename template {uploader}). */
  uploader?: string | null
  /** Phase 7: the user already chose Re-download / Keep both — skip the duplicate safety net. */
  skipDuplicateCheck?: boolean
  /**
   * v1.4.1: the format size (bytes) the Add dialog's duplicate pre-check
   * used — the safety net compares name+size with the SAME number, so
   * the two checks can never disagree. Null/omitted = unknown: the disk
   * check then matches by name alone, as before.
   */
  totalBytes?: number | null
  /** Phase 7: false = the caller already decided the filename (Add dialog preview); otherwise main applies smart naming. */
  applySmartName?: boolean
  /** v1.5: explicit organizer category (batch draft cards); wins over the rules. */
  category?: DownloadCategory | null
  /** v2.0: course membership (Study pack course adds only). */
  courseId?: string | null
  courseModule?: string | null
  courseIndex?: number | null
}

export interface EngineInfo {
  name: string
  version: string | null
  latest: string | null
  updateAvailable: boolean
  path: string | null
}

/**
 * Phase 7: one downloadable link found by the site grabber.
 * kind is decided by extension (or content-type for extension-less links).
 */
export type GrabberKind = 'image' | 'video' | 'audio' | 'document' | 'archive' | 'other'

export interface GrabberItem {
  /** Final URL after redirects — this is what gets downloaded. */
  url: string
  filename: string
  ext: string
  kind: GrabberKind
  /** Bytes from a HEAD request; null when the server did not say. */
  sizeBytes: number | null
}

/** Phase 7: result of scanning one page for downloadable links. */
export interface GrabberScanResult {
  ok: boolean
  /** Final page URL after redirects. */
  pageUrl: string
  title: string | null
  items: GrabberItem[]
  /** Error code when ok is false ('invalid-url' | 'not-found' | 'forbidden' | 'network' | 'not-html' | 'page-too-large' | 'unknown'). */
  error?: string
}

/** Phase 5: Local API status, shown in Settings > Browser & Cookies. */
export interface ExtensionApiStatus {
  running: boolean
  /** The port the Local API listens on (null when not running). */
  port: number | null
  /** The pairing token (shown so the user can copy it into the extension). */
  token: string
  /** v1.2.0: epoch ms of the last request from the extension (null = never seen). */
  extensionSeenAt: number | null
  /**
   * Next-level: the extension's own Options page URL, as reported by the
   * extension on its status ping (chrome-extension://…/options.html or
   * moz-extension://…/options.html). Null until the extension has
   * checked in — the one-click Pair button needs it.
   */
  extensionOptionsUrl: string | null
}

/**
 * Next-level (dialog-first extension handoff): one floating-button send
 * waiting for the user in the Add dialog. The Local API stores it and
 * the renderer opens the dialog the moment it arrives — the download
 * itself only starts when the user confirms, so the extension POST
 * never waits for yt-dlp extraction (~7–11 s) any more.
 *
 * `cookiesFile` is a temp Netscape file under userData/ext-cookies.
 * Whoever takes the request owns that file: the queue deletes it when
 * the download completes or is removed; a discard deletes it at once.
 */
export interface ExtensionDownloadRequest {
  url: string
  /** Temp cookies file (null when the extension sent no cookies). */
  cookiesFile: string | null
  userAgent: string | null
  referer: string | null
  /** Plain-file headers (User-Agent / Referer / Cookie) for aria2. */
  headers: string[]
  mirrors: string[]
}

/**
 * Hooks the Local API calls when an extension send arrives — wired in
 * index.ts so the API module stays UI-free.
 */
export interface LocalApiHooks {
  /** Open the Add dialog for this URL (the renderer runs fetchInfo in the background). */
  onExtensionDownload: (req: ExtensionDownloadRequest) => void
  /**
   * Direct download started (POST /downloads with `direct: true` —
   * kept for API senders; the extension's floating button opens the
   * Add dialog now, and the AI Assistant calls addFromExtension
   * in-process): the download is already queued — show the window so
   * the user sees it in progress. No dialog is opened for this path.
   */
  onDirectDownloadStarted?: (id: string) => void
}

/**
 * v1.2.0: one self-check row from the Setup & diagnostics section.
 * detailKey is an i18n key; the renderer translates it with detailParams.
 */
export type DiagnosticId =
  'localApi' | 'ytdlp' | 'aria2' | 'extension' | 'downloadDir' | 'binaries' | 'engineAutoUpdate'
export type DiagnosticStatus = 'ok' | 'warn' | 'fail'
export type DiagnosticFix = 'updateYtdlp' | 'openSetup' | 'chooseFolder'

export interface DiagnosticCheck {
  id: DiagnosticId
  status: DiagnosticStatus
  detailKey: string
  detailParams?: Record<string, string | number>
  fix: DiagnosticFix | null
}

export interface DiagnosticsResult {
  checks: DiagnosticCheck[]
  ranAt: number
}

/**
 * Last engine auto-update attempt this session (startup check or
 * self-heal) — shown in Diagnostics. Null until the first attempt.
 */
export interface EngineAutoUpdateStatus {
  /** False when the installed/latest version could not be determined. */
  checked: boolean
  updated: boolean
  version: string | null
  error?: string
  at: number
}

/** Next-level: one video the subscription checker found (not yet downloaded). */
export interface SubscriptionVideo {
  id: string
  title: string
  url: string
  thumbnail: string | null
  duration: number | null
}

/** Next-level: a subscribed channel/playlist (DB table `subscriptions`). */
export interface Subscription {
  id: string
  url: string
  title: string
  uploader: string | null
  /** yt-dlp id of the newest video seen at subscribe time (baseline). */
  lastVideoId: string | null
  /** Epoch ms of the last check (null = never checked). */
  lastCheckedAt: number | null
  createdAt: number
  /** New videos waiting for the user (downloaded via consume). */
  pending: SubscriptionVideo[]
}
