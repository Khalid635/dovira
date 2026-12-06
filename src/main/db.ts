import { DatabaseSync } from 'node:sqlite'
import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import type {
  DownloadCategory,
  DownloadInfo,
  DownloadKind,
  DownloadStatus,
  Subscription,
  SubscriptionVideo
} from './types.ts'
import { categorize, CATEGORIES } from './smart/categorize.ts'

interface DownloadRow {
  id: string
  url: string
  title: string | null
  filename: string
  save_path: string
  kind: string
  format_label: string | null
  status: string
  total_bytes: number
  done_bytes: number
  error_code: string | null
  error_message: string | null
  thumbnail_url: string | null
  site: string | null
  remote_id: string | null
  engine: string
  engine_ref: string | null
  format_id: string | null
  format_string: string | null
  ytdlp_state: string | null
  sort_order: number
  speed_limit_kbps: number
  pinned: number
  category: string | null
  sha256: string | null
  sha256_checked_at: number | null
  name_conflict: number
  connections_override: number
  torrent_selection_pending: number
  torrent_files: string | null
  torrent_selection: string | null
  is_local: number
  publisher_sha256: string | null
  publisher_verified: number | null
  frame_hash: string | null
  duplicate_of_id: string | null
  original_filename: string | null
  suggested_name: string | null
  category_suggested: string | null
  lan_peer_id: string | null
  lan_peer_name: string | null
  lan_hash: string | null
  lan_files: string | null
  torrent_infohash: string | null
  course_id: string | null
  course_module: string | null
  course_index: number | null
  created_at: number
  started_at: number | null
  completed_at: number | null
}

interface CourseDbRow {
  id: string
  url: string
  title: string
  uploader: string | null
  folder: string
  quality: string
  subtitles: number
  entries: string
  created_at: number
}

function rowToCourse(row: CourseDbRow): CourseRow {
  return {
    id: row.id,
    url: row.url,
    title: row.title,
    uploader: row.uploader,
    folder: row.folder,
    quality: row.quality ?? '',
    subtitles: row.subtitles === 1,
    entries: row.entries ?? '[]',
    createdAt: row.created_at
  }
}

interface SubscriptionRow {
  id: string
  url: string
  title: string
  uploader: string | null
  last_video_id: string | null
  last_checked_at: number | null
  created_at: number
  pending: string
}

export interface DownloadInsert {
  id: string
  url: string
  title?: string | null
  filename: string
  savePath: string
  kind: DownloadKind
  formatLabel?: string | null
  status: DownloadStatus
  totalBytes: number
  doneBytes: number
  errorCode?: string | null
  errorMessage?: string | null
  thumbnailUrl?: string | null
  site?: string | null
  remoteId?: string | null
  engine?: string
  engineRef?: string | null
  formatId?: string | null
  formatString?: string | null
  ytdlpState?: string | null
  sortOrder?: number
  /** Phase 7: per-download speed limit in KB/s, 0 = use the global limit. */
  speedLimitKBps?: number
  /** Next-level: pinned to the top of the queue. */
  pinned?: boolean
  /** v1.5: organizer category. */
  category?: DownloadCategory
  /** v1.6: unresolved name conflict + per-task connection tuner. */
  nameConflict?: boolean
  connectionsOverride?: number
  /** v1.7: torrent file-selection state (JSON in the DB). */
  torrentSelectionPending?: boolean
  torrentFiles?: string | null
  torrentSelection?: string | null
  /** v1.8: local-route download (LAN/private/local-mirror host). */
  isLocal?: boolean
  /** v1.9: LAN fetch source (paired peer + expected hashes). */
  lanPeerId?: string | null
  lanPeerName?: string | null
  lanHash?: string | null
  lanFiles?: string | null
  torrentInfoHash?: string | null
  /** v2.0: Study-pack course membership. */
  courseId?: string | null
  courseModule?: string | null
  courseIndex?: number | null
  createdAt: number
  startedAt?: number | null
  completedAt?: number | null
}

export interface DownloadPatch {
  /** v1.6: relink swaps the URL (and its site) in place. */
  url?: string
  site?: string | null
  status?: DownloadStatus
  totalBytes?: number
  doneBytes?: number
  errorCode?: string | null
  errorMessage?: string | null
  startedAt?: number | null
  completedAt?: number | null
  engineRef?: string | null
  filename?: string
  savePath?: string
  title?: string | null
  thumbnailUrl?: string | null
  formatLabel?: string | null
  formatString?: string | null
  ytdlpState?: string | null
  sortOrder?: number
  speedLimitKBps?: number
  /** Next-level: pinned to the top of the queue. */
  pinned?: boolean
  /** v1.5: organizer category + SHA-256 verification result. */
  category?: DownloadCategory
  sha256?: string | null
  sha256CheckedAt?: number | null
  /** v1.6: unresolved name conflict + per-task connection tuner. */
  nameConflict?: boolean
  connectionsOverride?: number
  /** v1.7: torrent file-selection state (JSON strings in the DB). */
  torrentSelectionPending?: boolean
  torrentFiles?: string | null
  torrentSelection?: string | null
  /** v1.8: Signature core fields. */
  isLocal?: boolean
  publisherSha256?: string | null
  publisherVerified?: boolean | null
  frameHash?: string | null
  duplicateOfId?: string | null
  originalFilename?: string | null
  suggestedName?: string | null
  categorySuggested?: DownloadCategory | null
  /** v1.9: LAN fetch source fields (lanFiles is a JSON string). */
  lanPeerId?: string | null
  lanPeerName?: string | null
  lanHash?: string | null
  lanFiles?: string | null
  torrentInfoHash?: string | null
  /** v2.0: Study-pack course membership. */
  courseId?: string | null
  courseModule?: string | null
  courseIndex?: number | null
}

/** v2.0: one persisted course (the plan lives in `entries` JSON). */
export interface CourseRow {
  id: string
  url: string
  title: string
  uploader: string | null
  folder: string
  quality: string
  subtitles: boolean
  entries: string
  createdAt: number
}

/**
 * One migration per schema step. A new release adds a new entry — never edits
 * an old one (§4). Applied in order on open; a backup is taken first.
 */
const MIGRATIONS: { version: number; sql: string }[] = [
  {
    version: 1,
    sql: `
      CREATE TABLE IF NOT EXISTS downloads (
        id TEXT PRIMARY KEY,
        url TEXT NOT NULL,
        title TEXT,
        filename TEXT NOT NULL,
        save_path TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'file',
        format_label TEXT,
        status TEXT NOT NULL,
        total_bytes INTEGER NOT NULL DEFAULT 0,
        done_bytes INTEGER NOT NULL DEFAULT 0,
        error_code TEXT,
        error_message TEXT,
        thumbnail_url TEXT,
        site TEXT,
        remote_id TEXT,
        engine TEXT NOT NULL DEFAULT 'aria2',
        engine_ref TEXT,
        created_at INTEGER NOT NULL,
        started_at INTEGER,
        completed_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_downloads_status ON downloads(status);
      CREATE INDEX IF NOT EXISTS idx_downloads_created ON downloads(created_at);
    `
  },
  {
    // Phase 2: yt-dlp resume state — the exact format selector + the
    // .part/.ytdl state, so resume always reuses the SAME format (§8).
    version: 2,
    sql: `
      ALTER TABLE downloads ADD COLUMN format_id TEXT;
      ALTER TABLE downloads ADD COLUMN format_string TEXT;
      ALTER TABLE downloads ADD COLUMN ytdlp_state TEXT;
    `
  },
  {
    // Phase 3: queue position — lower sort_order starts first. Backfilled
    // from created_at so existing history keeps its relative order.
    version: 3,
    sql: `
      ALTER TABLE downloads ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0;
      UPDATE downloads SET sort_order = created_at;
      CREATE INDEX IF NOT EXISTS idx_downloads_sort ON downloads(sort_order);
    `
  },
  {
    // Phase 7: per-download speed limit (KB/s, 0 = use the global limit).
    version: 4,
    sql: `
      ALTER TABLE downloads ADD COLUMN speed_limit_kbps INTEGER NOT NULL DEFAULT 0;
    `
  },
  {
    // Next-level: pinned queue rows (pin sorts before sort_order) +
    // channel subscriptions (local polling, no server).
    version: 5,
    sql: `
      ALTER TABLE downloads ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
      CREATE TABLE IF NOT EXISTS subscriptions (
        id TEXT PRIMARY KEY,
        url TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        uploader TEXT,
        last_video_id TEXT,
        last_checked_at INTEGER,
        created_at INTEGER NOT NULL,
        pending TEXT NOT NULL DEFAULT '[]'
      );
    `
  },
  {
    // v1.5: organizer category (NULL = derive from filename/kind on read,
    // so pre-v1.5 rows categorize themselves) + SHA-256 verification.
    version: 6,
    sql: `
      ALTER TABLE downloads ADD COLUMN category TEXT;
      ALTER TABLE downloads ADD COLUMN sha256 TEXT;
      ALTER TABLE downloads ADD COLUMN sha256_checked_at INTEGER;
    `
  },
  {
    // v1.6 (Resilience): name-conflict queue flag (the row waits for
    // the user's overwrite/rename/skip choice across restarts) +
    // per-task connection tuner (0 = auto).
    version: 7,
    sql: `
      ALTER TABLE downloads ADD COLUMN name_conflict INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE downloads ADD COLUMN connections_override INTEGER NOT NULL DEFAULT 0;
    `
  },
  {
    // v1.7 (Sniffing+Torrent): torrent file-selection state — pending
    // flag (the row waits for the dialog across restarts), the parsed
    // file list, and the chosen selection + priorities (JSON).
    version: 8,
    sql: `
      ALTER TABLE downloads ADD COLUMN torrent_selection_pending INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE downloads ADD COLUMN torrent_files TEXT;
      ALTER TABLE downloads ADD COLUMN torrent_selection TEXT;
    `
  },
  {
    // v1.8 (Signature core): local-route flag, publisher verification,
    // perceptual frame hash + duplicate link, clean-rename undo/suggest,
    // category suggestion — plus the per-day data-usage ledger that
    // feeds the monthly budget and the night-window cap.
    version: 9,
    sql: `
      ALTER TABLE downloads ADD COLUMN is_local INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE downloads ADD COLUMN publisher_sha256 TEXT;
      ALTER TABLE downloads ADD COLUMN publisher_verified INTEGER;
      ALTER TABLE downloads ADD COLUMN frame_hash TEXT;
      ALTER TABLE downloads ADD COLUMN duplicate_of_id TEXT;
      ALTER TABLE downloads ADD COLUMN original_filename TEXT;
      ALTER TABLE downloads ADD COLUMN suggested_name TEXT;
      ALTER TABLE downloads ADD COLUMN category_suggested TEXT;
      CREATE TABLE IF NOT EXISTS data_usage (
        day TEXT PRIMARY KEY,
        bytes INTEGER NOT NULL DEFAULT 0,
        local_bytes INTEGER NOT NULL DEFAULT 0
      );
    `
  },
  {
    // v1.9 (LAN hostel cache): LAN fetch source per download (peer +
    // expected hashes, so a paused LAN fetch resumes from the peer),
    // the torrent infohash (LAN index key), paired peers (shared
    // secret encrypted at rest), and QR share tokens (hash only).
    version: 10,
    sql: `
      ALTER TABLE downloads ADD COLUMN lan_peer_id TEXT;
      ALTER TABLE downloads ADD COLUMN lan_peer_name TEXT;
      ALTER TABLE downloads ADD COLUMN lan_hash TEXT;
      ALTER TABLE downloads ADD COLUMN lan_files TEXT;
      ALTER TABLE downloads ADD COLUMN torrent_infohash TEXT;
      CREATE TABLE IF NOT EXISTS lan_peers (
        instance_id TEXT PRIMARY KEY,
        display_name TEXT NOT NULL,
        host TEXT NOT NULL,
        port INTEGER NOT NULL,
        secret_encrypted TEXT NOT NULL DEFAULT '',
        secret_plain TEXT NOT NULL DEFAULT '',
        paired_at INTEGER NOT NULL,
        last_seen_at INTEGER,
        manual INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS lan_shares (
        token_hash TEXT PRIMARY KEY,
        download_id TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        revoked INTEGER NOT NULL DEFAULT 0,
        download_count INTEGER NOT NULL DEFAULT 0
      );
    `
  },
  {
    // v2.0 (Study pack): course membership per download (course id,
    // module label, playlist position) + the courses table holding
    // the persisted plan (entries JSON) so a course can resume
    // missing lectures after a restart. Inert while Study mode is
    // off — no rows are ever written.
    version: 11,
    sql: `
      ALTER TABLE downloads ADD COLUMN course_id TEXT;
      ALTER TABLE downloads ADD COLUMN course_module TEXT;
      ALTER TABLE downloads ADD COLUMN course_index INTEGER;
      CREATE INDEX IF NOT EXISTS idx_downloads_course ON downloads(course_id);
      CREATE TABLE IF NOT EXISTS courses (
        id TEXT PRIMARY KEY,
        url TEXT NOT NULL,
        title TEXT NOT NULL,
        uploader TEXT,
        folder TEXT NOT NULL,
        quality TEXT NOT NULL DEFAULT '',
        subtitles INTEGER NOT NULL DEFAULT 1,
        entries TEXT NOT NULL DEFAULT '[]',
        created_at INTEGER NOT NULL
      );
    `
  }
]

function rowToInfo(row: DownloadRow): DownloadInfo {
  return {
    id: row.id,
    url: row.url,
    title: row.title,
    filename: row.filename,
    savePath: row.save_path,
    kind: (row.kind as DownloadKind) || 'file',
    formatLabel: row.format_label,
    status: row.status as DownloadStatus,
    totalBytes: row.total_bytes,
    doneBytes: row.done_bytes,
    speedBps: 0,
    etaSeconds: null,
    errorCode: row.error_code,
    errorMessage: row.error_message,
    thumbnailUrl: row.thumbnail_url,
    site: row.site,
    createdAt: row.created_at,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    engine: (row.engine as DownloadInfo['engine']) || 'aria2',
    formatId: row.format_id,
    formatString: row.format_string,
    ytdlpState: row.ytdlp_state,
    sortOrder: row.sort_order ?? row.created_at,
    speedLimitKBps: row.speed_limit_kbps ?? 0,
    pinned: row.pinned === 1,
    category:
      row.category && (CATEGORIES as readonly string[]).includes(row.category)
        ? (row.category as DownloadCategory)
        : categorize({ filename: row.filename, kind: (row.kind as DownloadKind) || 'file' }),
    sha256: row.sha256 ?? null,
    sha256CheckedAt: row.sha256_checked_at ?? null,
    nameConflict: row.name_conflict === 1,
    conflictExistingSize: null,
    conflictExistingAt: null,
    conflictOwnedLive: false,
    connectionsOverride: row.connections_override ?? 0,
    pieceBitfield: null,
    numPieces: 0,
    pieceLength: 0,
    connections: 0,
    seeders: 0,
    retryCount: 0,
    torrentSelectionPending: row.torrent_selection_pending === 1,
    torrentFiles: parseTorrentFiles(row.torrent_files),
    ...parseTorrentSelection(row.torrent_selection),
    peers: 0,
    leechers: 0,
    uploadBytes: 0,
    uploadSpeedBps: 0,
    ratio: 0,
    dhtEnabled: null,
    topPeerDownBps: 0,
    topPeerUpBps: 0,
    isLocal: row.is_local === 1,
    publisherSha256: row.publisher_sha256 ?? null,
    publisherVerified:
      row.publisher_verified === null || row.publisher_verified === undefined
        ? null
        : row.publisher_verified === 1,
    frameHash: row.frame_hash ?? null,
    duplicateOfId: row.duplicate_of_id ?? null,
    originalFilename: row.original_filename ?? null,
    suggestedName: row.suggested_name ?? null,
    categorySuggested:
      row.category_suggested && (CATEGORIES as readonly string[]).includes(row.category_suggested)
        ? (row.category_suggested as DownloadCategory)
        : null,
    budgetPaused: false,
    lanPeerId: row.lan_peer_id ?? null,
    lanPeerName: row.lan_peer_name ?? null,
    lanHash: row.lan_hash ?? null,
    lanFiles: parseLanFiles(row.lan_files),
    torrentInfoHash: row.torrent_infohash ?? null,
    courseId: row.course_id ?? null,
    courseModule: row.course_module ?? null,
    courseIndex: row.course_index ?? null
  }
}

function parseLanFiles(json: string | null): DownloadInfo['lanFiles'] {
  if (!json) return []
  try {
    const v: unknown = JSON.parse(json)
    if (!Array.isArray(v)) return []
    return v.filter(
      (f): f is DownloadInfo['lanFiles'][number] =>
        typeof f === 'object' &&
        f !== null &&
        typeof (f as { path?: unknown }).path === 'string' &&
        typeof (f as { sha256?: unknown }).sha256 === 'string'
    )
  } catch {
    return []
  }
}

function parseTorrentFiles(json: string | null): DownloadInfo['torrentFiles'] {
  if (!json) return []
  try {
    const v: unknown = JSON.parse(json)
    if (!Array.isArray(v)) return []
    return v.filter(
      (f): f is DownloadInfo['torrentFiles'][number] =>
        typeof f === 'object' && f !== null && typeof (f as { index?: unknown }).index === 'number'
    )
  } catch {
    return []
  }
}

function parseTorrentSelection(json: string | null): {
  torrentSelected: number[]
  torrentPriorities: Record<string, 'normal' | 'high'>
  torrentSelectionExpanded: boolean
} {
  const empty = { torrentSelected: [], torrentPriorities: {}, torrentSelectionExpanded: true }
  if (!json) return empty
  try {
    const v = JSON.parse(json) as {
      selected?: unknown
      priorities?: unknown
      expanded?: unknown
    }
    const selected = Array.isArray(v.selected)
      ? v.selected.filter((i): i is number => typeof i === 'number')
      : []
    const priorities: Record<string, 'normal' | 'high'> = {}
    if (typeof v.priorities === 'object' && v.priorities !== null) {
      for (const [k, val] of Object.entries(v.priorities as Record<string, unknown>)) {
        if (val === 'high') priorities[k] = 'high'
      }
    }
    return {
      torrentSelected: selected,
      torrentPriorities: priorities,
      torrentSelectionExpanded: v.expanded !== false
    }
  } catch {
    return empty
  }
}

function rowToSubscription(row: SubscriptionRow): Subscription {
  let pending: SubscriptionVideo[] = []
  try {
    const parsed: unknown = JSON.parse(row.pending)
    if (Array.isArray(parsed)) pending = parsed as SubscriptionVideo[]
  } catch {
    pending = []
  }
  return {
    id: row.id,
    url: row.url,
    title: row.title,
    uploader: row.uploader,
    lastVideoId: row.last_video_id,
    lastCheckedAt: row.last_checked_at,
    createdAt: row.created_at,
    pending
  }
}

export class DoviraDb {
  private db: DatabaseSync

  constructor(dbPath: string) {
    mkdirSync(dirname(dbPath), { recursive: true })
    this.db = new DatabaseSync(dbPath)
    this.db.exec('PRAGMA journal_mode = WAL;')
    this.migrate(dbPath)
  }

  private currentVersion(): number {
    const row = this.db.prepare('PRAGMA user_version').get() as { user_version: number }
    return row?.user_version ?? 0
  }

  private migrate(dbPath: string): void {
    const current = this.currentVersion()
    const pending = MIGRATIONS.filter((m) => m.version > current)
    if (pending.length === 0) return
    // Backup before touching the schema — history loss is data loss (§4).
    if (existsSync(dbPath)) {
      try {
        copyFileSync(dbPath, `${dbPath}.bak`)
      } catch {
        // Backup is best-effort; a failure here must not block the migration.
      }
    }
    for (const m of pending) {
      try {
        this.db.exec(m.sql)
        this.db.exec(`PRAGMA user_version = ${m.version}`)
      } catch (err) {
        // Never wipe user data and start fresh. Surface the failure instead.
        throw new Error(
          `Database migration to version ${m.version} failed. ` +
            `A backup was kept at ${dbPath}.bak — restore it and try again.`,
          { cause: err }
        )
      }
    }
  }

  insertDownload(d: DownloadInsert): void {
    this.db
      .prepare(
        `INSERT INTO downloads
          (id, url, title, filename, save_path, kind, format_label, status,
           total_bytes, done_bytes, error_code, error_message, thumbnail_url,
           site, remote_id, engine, engine_ref, format_id, format_string,
           ytdlp_state, sort_order, speed_limit_kbps, pinned, created_at, started_at, completed_at,
           category, sha256, sha256_checked_at, name_conflict, connections_override,
           torrent_selection_pending, torrent_files, torrent_selection, is_local,
           lan_peer_id, lan_peer_name, lan_hash, lan_files, torrent_infohash,
           course_id, course_module, course_index)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        d.id,
        d.url,
        d.title ?? null,
        d.filename,
        d.savePath,
        d.kind,
        d.formatLabel ?? null,
        d.status,
        d.totalBytes,
        d.doneBytes,
        d.errorCode ?? null,
        d.errorMessage ?? null,
        d.thumbnailUrl ?? null,
        d.site ?? null,
        d.remoteId ?? null,
        d.engine ?? 'aria2',
        d.engineRef ?? null,
        d.formatId ?? null,
        d.formatString ?? null,
        d.ytdlpState ?? null,
        d.sortOrder ?? d.createdAt,
        d.speedLimitKBps ?? 0,
        d.pinned ? 1 : 0,
        d.createdAt,
        d.startedAt ?? null,
        d.completedAt ?? null,
        d.category ?? null,
        null,
        null,
        d.nameConflict ? 1 : 0,
        d.connectionsOverride ?? 0,
        d.torrentSelectionPending ? 1 : 0,
        d.torrentFiles ?? null,
        d.torrentSelection ?? null,
        d.isLocal ? 1 : 0,
        d.lanPeerId ?? null,
        d.lanPeerName ?? null,
        d.lanHash ?? null,
        d.lanFiles ?? null,
        d.torrentInfoHash ?? null,
        d.courseId ?? null,
        d.courseModule ?? null,
        d.courseIndex ?? null
      )
  }

  updateDownload(id: string, patch: DownloadPatch): void {
    const sets: string[] = []
    const values: Array<string | number | null> = []
    const map: [keyof DownloadPatch, string][] = [
      ['url', 'url'],
      ['site', 'site'],
      ['status', 'status'],
      ['totalBytes', 'total_bytes'],
      ['doneBytes', 'done_bytes'],
      ['errorCode', 'error_code'],
      ['errorMessage', 'error_message'],
      ['startedAt', 'started_at'],
      ['completedAt', 'completed_at'],
      ['engineRef', 'engine_ref'],
      ['filename', 'filename'],
      ['savePath', 'save_path'],
      ['title', 'title'],
      ['thumbnailUrl', 'thumbnail_url'],
      ['formatLabel', 'format_label'],
      ['formatString', 'format_string'],
      ['ytdlpState', 'ytdlp_state'],
      ['sortOrder', 'sort_order'],
      ['speedLimitKBps', 'speed_limit_kbps'],
      ['pinned', 'pinned'],
      ['category', 'category'],
      ['sha256', 'sha256'],
      ['sha256CheckedAt', 'sha256_checked_at'],
      ['nameConflict', 'name_conflict'],
      ['connectionsOverride', 'connections_override'],
      ['torrentSelectionPending', 'torrent_selection_pending'],
      ['torrentFiles', 'torrent_files'],
      ['torrentSelection', 'torrent_selection'],
      ['isLocal', 'is_local'],
      ['publisherSha256', 'publisher_sha256'],
      ['publisherVerified', 'publisher_verified'],
      ['frameHash', 'frame_hash'],
      ['duplicateOfId', 'duplicate_of_id'],
      ['originalFilename', 'original_filename'],
      ['suggestedName', 'suggested_name'],
      ['categorySuggested', 'category_suggested'],
      ['lanPeerId', 'lan_peer_id'],
      ['lanPeerName', 'lan_peer_name'],
      ['lanHash', 'lan_hash'],
      ['lanFiles', 'lan_files'],
      ['torrentInfoHash', 'torrent_infohash'],
      ['courseId', 'course_id'],
      ['courseModule', 'course_module'],
      ['courseIndex', 'course_index']
    ]
    for (const [key, col] of map) {
      if (patch[key] !== undefined) {
        sets.push(`${col} = ?`)
        // Booleans in the patch are 0/1 in the DB; publisherVerified is
        // tri-state (null stays null — "not checked" is not "mismatch").
        if (
          key === 'pinned' ||
          key === 'nameConflict' ||
          key === 'torrentSelectionPending' ||
          key === 'isLocal'
        ) {
          values.push((patch[key] as boolean) ? 1 : 0)
        } else if (key === 'publisherVerified') {
          const v = patch[key] as boolean | null
          values.push(v === null ? null : v ? 1 : 0)
        } else {
          values.push(patch[key] as string | number | null)
        }
      }
    }
    if (sets.length === 0) return
    values.push(id)
    this.db.prepare(`UPDATE downloads SET ${sets.join(', ')} WHERE id = ?`).run(...values)
  }

  getDownload(id: string): DownloadInfo | null {
    const row = this.db.prepare('SELECT * FROM downloads WHERE id = ?').get(id) as unknown as
      DownloadRow | undefined
    return row ? rowToInfo(row) : null
  }

  /**
   * Phase 7 (v1.0): duplicate check — a COMPLETED row with the same URL,
   * or the same extractor+video-id AND format. Live rows are excluded:
   * they resume instead of duplicating. remote_id/format_id NULLs never
   * match (SQL NULL = NULL is false, and the IS NOT NULL guards make
   * that explicit).
   *
   * v1.6 (kind-blind fix): the URL branch now also requires the same
   * KIND (and, when both sides know a format, the same format). The
   * same video URL downloaded as 720p video must not block an MP3
   * audio download, and a 1080p re-download is not a duplicate of the
   * 720p one. kind=null keeps the old URL-only behavior for callers
   * that genuinely don't know the kind yet.
   */
  findCompletedDuplicate(
    url: string,
    remoteId: string | null,
    formatId: string | null,
    kind: DownloadKind | null = null
  ): {
    id: string
    url: string
    filename: string
    savePath: string
    totalBytes: number
    completedAt: number | null
  } | null {
    const row = this.db
      .prepare(
        `SELECT id, url, filename, save_path, total_bytes, completed_at FROM downloads
         WHERE status = 'completed'
           AND (
             (url = ?
               AND (? IS NULL OR kind = ?)
               AND (? IS NULL OR format_id IS NULL OR format_id = ?))
             OR (remote_id = ? AND remote_id IS NOT NULL AND format_id = ? AND format_id IS NOT NULL)
           )
         ORDER BY completed_at DESC LIMIT 1`
      )
      .get(url, kind, kind, formatId, formatId, remoteId, formatId) as unknown as
      | {
          id: string
          url: string
          filename: string
          save_path: string
          total_bytes: number
          completed_at: number | null
        }
      | undefined
    if (!row) return null
    return {
      id: row.id,
      url: row.url,
      filename: row.filename,
      savePath: row.save_path,
      totalBytes: row.total_bytes,
      completedAt: row.completed_at
    }
  }

  listDownloads(): DownloadInfo[] {
    const rows = this.db
      .prepare('SELECT * FROM downloads ORDER BY created_at DESC')
      .all() as unknown as DownloadRow[]
    return rows.map(rowToInfo)
  }

  deleteDownload(id: string): void {
    this.db.prepare('DELETE FROM downloads WHERE id = ?').run(id)
  }

  /**
   * Phase 3: removes only finished records (completed / failed / cancelled).
   * Active downloads are never touched — and no file is ever deleted here.
   * Returns how many records were removed.
   */
  clearHistory(): number {
    const result = this.db
      .prepare("DELETE FROM downloads WHERE status IN ('completed', 'failed', 'cancelled')")
      .run() as unknown as { changes: number }
    return result.changes ?? 0
  }

  // ---------------------------------------------------------------
  // v1.8: data-usage ledger (per local day). Metered bytes and
  // local-route bytes are tracked separately so the monthly budget
  // and night cap can exempt local traffic.
  // ---------------------------------------------------------------

  /** Add downloaded bytes to a day's ledger row (created on first use). */
  addUsage(day: string, bytes: number, localBytes: number): void {
    if (bytes <= 0 && localBytes <= 0) return
    this.db
      .prepare(
        `INSERT INTO data_usage (day, bytes, local_bytes) VALUES (?, ?, ?)
         ON CONFLICT(day) DO UPDATE SET
           bytes = bytes + excluded.bytes,
           local_bytes = local_bytes + excluded.local_bytes`
      )
      .run(day, Math.max(0, Math.floor(bytes)), Math.max(0, Math.floor(localBytes)))
  }

  /** Ledger totals for one day (zeros when the day has no row). */
  usageForDay(day: string): { bytes: number; localBytes: number } {
    const row = this.db
      .prepare('SELECT bytes, local_bytes FROM data_usage WHERE day = ?')
      .get(day) as { bytes: number; local_bytes: number } | undefined
    return { bytes: row?.bytes ?? 0, localBytes: row?.local_bytes ?? 0 }
  }

  /** Ledger totals across an explicit day list (night windows span 2 days). */
  usageForDays(days: string[]): { bytes: number; localBytes: number } {
    let bytes = 0
    let localBytes = 0
    for (const day of days) {
      const u = this.usageForDay(day)
      bytes += u.bytes
      localBytes += u.localBytes
    }
    return { bytes, localBytes }
  }

  /** Ledger totals for a calendar month ("YYYY-MM" prefix). */
  usageForMonth(monthPrefix: string): { bytes: number; localBytes: number } {
    const row = this.db
      .prepare(
        `SELECT COALESCE(SUM(bytes), 0) AS bytes, COALESCE(SUM(local_bytes), 0) AS local_bytes
         FROM data_usage WHERE day LIKE ?`
      )
      .get(`${monthPrefix}%`) as { bytes: number; local_bytes: number } | undefined
    return { bytes: row?.bytes ?? 0, localBytes: row?.local_bytes ?? 0 }
  }

  /**
   * v1.8: completed videos that carry a perceptual frame hash — the
   * candidate set for duplicate-content detection (newest first).
   */
  listFrameHashes(excludeId: string): { id: string; frameHash: string }[] {
    const rows = this.db
      .prepare(
        `SELECT id, frame_hash FROM downloads
         WHERE status = 'completed' AND frame_hash IS NOT NULL AND id != ?
         ORDER BY completed_at DESC LIMIT 200`
      )
      .all(excludeId) as unknown as { id: string; frame_hash: string }[]
    return rows.map((r) => ({ id: r.id, frameHash: r.frame_hash }))
  }

  getSetting(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as
      { value: string } | undefined
    return row ? row.value : null
  }

  // ---------------------------------------------------------------
  // Next-level: channel subscriptions (DB table `subscriptions`).
  // ---------------------------------------------------------------

  listSubscriptions(): Subscription[] {
    const rows = this.db
      .prepare('SELECT * FROM subscriptions ORDER BY created_at ASC')
      .all() as unknown as SubscriptionRow[]
    return rows.map(rowToSubscription)
  }

  getSubscription(id: string): Subscription | null {
    const row = this.db.prepare('SELECT * FROM subscriptions WHERE id = ?').get(id) as unknown as
      SubscriptionRow | undefined
    return row ? rowToSubscription(row) : null
  }

  findSubscriptionByUrl(url: string): Subscription | null {
    const row = this.db.prepare('SELECT * FROM subscriptions WHERE url = ?').get(url) as unknown as
      SubscriptionRow | undefined
    return row ? rowToSubscription(row) : null
  }

  insertSubscription(s: {
    id: string
    url: string
    title: string
    uploader: string | null
    lastVideoId: string | null
    createdAt: number
  }): void {
    this.db
      .prepare(
        `INSERT INTO subscriptions
          (id, url, title, uploader, last_video_id, last_checked_at, created_at, pending)
         VALUES (?, ?, ?, ?, ?, NULL, ?, '[]')`
      )
      .run(s.id, s.url, s.title, s.uploader, s.lastVideoId, s.createdAt)
  }

  updateSubscription(
    id: string,
    patch: {
      title?: string
      uploader?: string | null
      lastVideoId?: string | null
      lastCheckedAt?: number | null
      pending?: SubscriptionVideo[]
    }
  ): void {
    const sets: string[] = []
    const values: Array<string | number | null> = []
    const map: [keyof typeof patch, string][] = [
      ['title', 'title'],
      ['uploader', 'uploader'],
      ['lastVideoId', 'last_video_id'],
      ['lastCheckedAt', 'last_checked_at']
    ]
    for (const [key, col] of map) {
      if (patch[key] !== undefined) {
        sets.push(`${col} = ?`)
        values.push(patch[key] as string | number | null)
      }
    }
    if (patch.pending !== undefined) {
      sets.push('pending = ?')
      values.push(JSON.stringify(patch.pending))
    }
    if (sets.length === 0) return
    values.push(id)
    this.db.prepare(`UPDATE subscriptions SET ${sets.join(', ')} WHERE id = ?`).run(...values)
  }

  deleteSubscription(id: string): void {
    this.db.prepare('DELETE FROM subscriptions WHERE id = ?').run(id)
  }

  // ---------------------------------------------------------------
  // v2.0 (Study pack): persisted courses. The plan (entries JSON)
  // is stored so missing lectures can be re-added on resume.
  // ---------------------------------------------------------------

  listCourses(): CourseRow[] {
    const rows = this.db
      .prepare('SELECT * FROM courses ORDER BY created_at ASC')
      .all() as unknown as CourseDbRow[]
    return rows.map(rowToCourse)
  }

  getCourse(id: string): CourseRow | null {
    const row = this.db.prepare('SELECT * FROM courses WHERE id = ?').get(id) as unknown as
      CourseDbRow | undefined
    return row ? rowToCourse(row) : null
  }

  findCourseByUrl(url: string): CourseRow | null {
    const row = this.db.prepare('SELECT * FROM courses WHERE url = ?').get(url) as unknown as
      CourseDbRow | undefined
    return row ? rowToCourse(row) : null
  }

  insertCourse(c: CourseRow): void {
    this.db
      .prepare(
        `INSERT INTO courses
          (id, url, title, uploader, folder, quality, subtitles, entries, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        c.id,
        c.url,
        c.title,
        c.uploader,
        c.folder,
        c.quality,
        c.subtitles ? 1 : 0,
        c.entries,
        c.createdAt
      )
  }

  updateCourseEntries(id: string, entries: string): void {
    this.db.prepare('UPDATE courses SET entries = ? WHERE id = ?').run(entries, id)
  }

  deleteCourse(id: string): void {
    this.db.prepare('DELETE FROM courses WHERE id = ?').run(id)
  }

  /** Downloads belonging to one course (progress derivation). */
  listCourseDownloads(courseId: string): DownloadInfo[] {
    const rows = this.db
      .prepare('SELECT * FROM downloads WHERE course_id = ? ORDER BY course_index ASC')
      .all(courseId) as unknown as DownloadRow[]
    return rows.map(rowToInfo)
  }

  setSetting(key: string, value: string): void {
    this.db
      .prepare(
        'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
      )
      .run(key, value)
  }

  // ---------------------------------------------------------------
  // v1.9 (LAN hostel cache): paired peers + QR share tokens.
  // Secrets are stored encrypted (safeStorage) when available; the
  // plaintext column is the documented fallback, never both.
  // ---------------------------------------------------------------

  listLanPeers(): LanPeerRow[] {
    const rows = this.db
      .prepare('SELECT * FROM lan_peers ORDER BY paired_at ASC')
      .all() as unknown as LanPeerDbRow[]
    return rows.map(rowToLanPeer)
  }

  getLanPeer(instanceId: string): LanPeerRow | null {
    const row = this.db
      .prepare('SELECT * FROM lan_peers WHERE instance_id = ?')
      .get(instanceId) as unknown as LanPeerDbRow | undefined
    return row ? rowToLanPeer(row) : null
  }

  upsertLanPeer(p: LanPeerRow): void {
    this.db
      .prepare(
        `INSERT INTO lan_peers
          (instance_id, display_name, host, port, secret_encrypted, secret_plain,
           paired_at, last_seen_at, manual)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(instance_id) DO UPDATE SET
           display_name = excluded.display_name,
           host = excluded.host,
           port = excluded.port,
           secret_encrypted = excluded.secret_encrypted,
           secret_plain = excluded.secret_plain,
           last_seen_at = excluded.last_seen_at,
           manual = excluded.manual`
      )
      .run(
        p.instanceId,
        p.displayName,
        p.host,
        p.port,
        p.secretEncrypted,
        p.secretPlain,
        p.pairedAt,
        p.lastSeenAt,
        p.manual ? 1 : 0
      )
  }

  touchLanPeer(instanceId: string, host: string, port: number, displayName: string): void {
    this.db
      .prepare(
        'UPDATE lan_peers SET host = ?, port = ?, display_name = ?, last_seen_at = ? WHERE instance_id = ?'
      )
      .run(host, port, displayName, Date.now(), instanceId)
  }

  deleteLanPeer(instanceId: string): void {
    this.db.prepare('DELETE FROM lan_peers WHERE instance_id = ?').run(instanceId)
  }

  insertLanShare(s: {
    tokenHash: string
    downloadId: string
    expiresAt: number
    createdAt: number
  }): void {
    this.db
      .prepare(
        `INSERT INTO lan_shares (token_hash, download_id, expires_at, created_at, revoked, download_count)
         VALUES (?, ?, ?, ?, 0, 0)`
      )
      .run(s.tokenHash, s.downloadId, s.expiresAt, s.createdAt)
  }

  getLanShare(tokenHash: string): LanShareRow | null {
    const row = this.db
      .prepare('SELECT * FROM lan_shares WHERE token_hash = ?')
      .get(tokenHash) as unknown as LanShareDbRow | undefined
    return row ? rowToLanShare(row) : null
  }

  /** Active (unrevoked, unexpired) share for a download, newest first. */
  activeLanShareFor(downloadId: string, now: number): LanShareRow | null {
    const row = this.db
      .prepare(
        `SELECT * FROM lan_shares
         WHERE download_id = ? AND revoked = 0 AND expires_at > ?
         ORDER BY created_at DESC LIMIT 1`
      )
      .get(downloadId, now) as unknown as LanShareDbRow | undefined
    return row ? rowToLanShare(row) : null
  }

  revokeLanSharesFor(downloadId: string): void {
    this.db.prepare('UPDATE lan_shares SET revoked = 1 WHERE download_id = ?').run(downloadId)
  }

  bumpLanShareCount(tokenHash: string): void {
    this.db
      .prepare('UPDATE lan_shares SET download_count = download_count + 1 WHERE token_hash = ?')
      .run(tokenHash)
  }

  /** Drop expired/revoked share rows (housekeeping on LAN start). */
  pruneLanShares(now: number): void {
    this.db.prepare('DELETE FROM lan_shares WHERE revoked = 1 OR expires_at <= ?').run(now)
  }

  close(): void {
    this.db.close()
  }
}

/** v1.9: a paired LAN peer row (secret material included — main only). */
export interface LanPeerRow {
  instanceId: string
  displayName: string
  host: string
  port: number
  secretEncrypted: string
  secretPlain: string
  pairedAt: number
  lastSeenAt: number | null
  manual: boolean
}

interface LanPeerDbRow {
  instance_id: string
  display_name: string
  host: string
  port: number
  secret_encrypted: string
  secret_plain: string
  paired_at: number
  last_seen_at: number | null
  manual: number
}

function rowToLanPeer(row: LanPeerDbRow): LanPeerRow {
  return {
    instanceId: row.instance_id,
    displayName: row.display_name,
    host: row.host,
    port: row.port,
    secretEncrypted: row.secret_encrypted,
    secretPlain: row.secret_plain,
    pairedAt: row.paired_at,
    lastSeenAt: row.last_seen_at,
    manual: row.manual === 1
  }
}

/** v1.9: a QR share token row (only the token's SHA-256 is stored). */
export interface LanShareRow {
  tokenHash: string
  downloadId: string
  expiresAt: number
  createdAt: number
  revoked: boolean
  downloadCount: number
}

interface LanShareDbRow {
  token_hash: string
  download_id: string
  expires_at: number
  created_at: number
  revoked: number
  download_count: number
}

function rowToLanShare(row: LanShareDbRow): LanShareRow {
  return {
    tokenHash: row.token_hash,
    downloadId: row.download_id,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    revoked: row.revoked === 1,
    downloadCount: row.download_count
  }
}
