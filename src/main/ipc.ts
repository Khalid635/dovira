import { BrowserWindow, Notification, dialog, ipcMain, shell, app } from 'electron'
import type { OpenDialogOptions } from 'electron'
import { existsSync, readFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import type { DoviraDb } from './db.ts'
import type { SettingsManager } from './settings.ts'
import type { QueueManager } from './queue.ts'
import {
  getAria2Version,
  getDenoVersion,
  getFfmpegVersion,
  getYtDlpVersion,
  listEngines,
  updateYtDlp,
  type EngineSpec
} from './engines/versions.ts'
import { diskFreeBytes, getExtensionDir, ENGINE_FILES } from './util/paths.ts'
import { sha256File } from './checksum.ts'
import { recordEngineHashOverride } from './security.ts'
import { scanPage } from './grabber.ts'
import { mimeForPreview } from './localApi.ts'
import {
  discardExtensionRequest,
  peekAnyExtensionRequest,
  peekExtensionRequest,
  takeExtensionRequest
} from './extensionRequests.ts'
import type { SubscriptionManager } from './smart/subscriptions.ts'
import type {
  AddOptions,
  AppUpdateState,
  BatchRule,
  EngineAutoUpdateStatus,
  ExtensionApiStatus,
  GrabberScanResult,
  ImpersonateStatus,
  RpcStatus,
  Settings
} from './types.ts'
import { emptyRule, mergeModelRule, type RuleItem } from './smart/batchRules.ts'
import { GEMINI_KEY_KEYS, loadSecret, storeSecret } from './secretStore.ts'
import { safeStorage } from 'electron'
import type { TokenCrypto } from './tokenStore.ts'
import type { LanManager } from './lan/lanManager.ts'
import type { StudyManager } from './study/studyManager.ts'
import { parseHostPort } from './lan/netUtil.ts'

/** safeStorage adapter for secretStore (same shape as index/localApi). */
const secretCrypto: TokenCrypto = {
  isAvailable: () => safeStorage.isEncryptionAvailable(),
  encrypt: (plain: string) => {
    const buf = safeStorage.encryptString(plain)
    if (!buf || buf.length === 0) throw new Error('safeStorage encryption failed')
    return buf.toString('base64')
  },
  decrypt: (ciphertext: string) => {
    const plain = safeStorage.decryptString(Buffer.from(ciphertext, 'base64'))
    if (!plain) throw new Error('safeStorage decryption failed')
    return plain
  }
}

/**
 * v1.8: secrets never cross to the renderer. Settings responses
 * blank the Gemini key + RPC token fields (ciphertext included);
 * the renderer learns "a key is set" from dedicated status IPCs,
 * and writes keys only through setGeminiKey / rpc:regenerate.
 */
function sanitizeSettings(s: Settings): Settings {
  return { ...s, geminiApiKey: '', geminiApiKeyEncrypted: '', rpcToken: '', rpcTokenEncrypted: '' }
}
import { logMain } from './logger.ts'
import { runDiagnostics } from './diagnostics.ts'
import type { Aria2Manager } from './engines/aria2.ts'
import type { SchedulerManager } from './scheduler.ts'
import type { LocalApiServer } from './localApi.ts'
import type { AppUpdater } from './updater.ts'

export interface IpcDeps {
  queue: QueueManager
  settings: SettingsManager
  db: DoviraDb
  /** Phase 6: null on macOS/Linux when no source-built aria2c is bundled. */
  aria2Binary: string | null
  /** v1.2.0: aria2 daemon (null on macOS/Linux when no source-built aria2c is bundled). */
  aria2: Aria2Manager | null
  ytDlpBinary: string | null
  ffmpegBinary: string | null
  denoBinary: string | null
  binDir: string
  /** Security: engine binaries for the startup/diagnostics hash check. */
  engineBinaries: { name: string; path: string | null }[]
  /** userData dir — reads/writes hashes recorded after engine updates. */
  userData: string
  getMainWindow: () => BrowserWindow | null
  /** Phase 3: scheduler status + countdown cancel. */
  scheduler: SchedulerManager
  /** Phase 5: Local API (token + status for Settings > Browser & Cookies). */
  localApi: LocalApiServer
  /** Phase 6: app auto-update (check / download / install). */
  updater: AppUpdater
  /** Next-level: channel subscriptions (local polling). */
  subscriptions: SubscriptionManager
  /** Phase 3: called after every settings:set — applies launch-at-startup, clipboard watch, etc. */
  onSettingsChanged: (s: Settings) => void
  /** Last engine auto-update attempt this session (startup check or self-heal) — shown in Diagnostics. */
  getLastEngineAutoUpdate: () => EngineAutoUpdateStatus | null
  /** v1.6: yt-dlp impersonation support + active target (Settings > Engines). */
  getImpersonateStatus: () => Promise<ImpersonateStatus>
  /** v1.9: LAN hostel cache manager (Settings > LAN sharing). */
  lanManager: LanManager
  /** v2.0: Study-pack manager (Settings > Study + Study page). */
  studyManager: StudyManager
  /** v1.8: RPC server status (Settings > Automation). */
  getRpcStatus: () => RpcStatus
  /** v1.8: regenerate the RPC token; returns the fresh status. */
  regenerateRpcToken: () => RpcStatus
}

/**
 * IPC contract (§5). Main re-validates every input — the UI is never trusted.
 * Events: dovira:download:progress (~500ms), dovira:download:status,
 * dovira:toast.
 */
export function registerIpc(deps: IpcDeps): void {
  const { queue, settings } = deps

  // Preload self-report (sent from src/preload/index.ts after the bridge
  // is exposed). If main never logs this line, the preload never ran.
  ipcMain.on('dovira:bridge:ready', () => {
    logMain('info', 'preload ran: bridge exposed to renderer')
  })

  ipcMain.handle('dovira:downloads:list', () => queue.list())
  // Issue #2: the duplicate panel's Re-download / Keep both pass
  // skipDuplicateCheck through for plain files (videos already had it).
  ipcMain.handle(
    'dovira:downloads:add',
    async (_e, url: unknown, saveDir: unknown, opts: unknown) => {
      if (typeof url !== 'string') return { ok: false, error: 'invalid-url' }
      const o = (opts ?? {}) as {
        skipDuplicateCheck?: unknown
        category?: unknown
        lanPeerId?: unknown
        lanPeerName?: unknown
        lanHash?: unknown
        lanSize?: unknown
        lanFiles?: unknown
      }
      // v1.9: LAN fetch plan from the Add-dialog chip — main
      // re-validates every field (peer id shape, hash shape, sizes).
      const lanFiles = Array.isArray(o.lanFiles)
        ? o.lanFiles
            .filter(
              (f): f is { path: string; size: number; sha256: string } =>
                f !== null &&
                typeof f === 'object' &&
                typeof (f as { path?: unknown }).path === 'string' &&
                typeof (f as { size?: unknown }).size === 'number' &&
                (f as { size: number }).size > 0 &&
                typeof (f as { sha256?: unknown }).sha256 === 'string' &&
                /^[0-9a-f]{64}$/.test((f as { sha256: string }).sha256)
            )
            .slice(0, 512)
        : undefined
      const res = await queue.add(url, typeof saveDir === 'string' ? saveDir : undefined, {
        skipDuplicateCheck: o.skipDuplicateCheck === true,
        category: typeof o.category === 'string' ? o.category : null,
        lanPeerId:
          typeof o.lanPeerId === 'string' && o.lanPeerId.length <= 64 ? o.lanPeerId : undefined,
        lanPeerName: typeof o.lanPeerName === 'string' ? o.lanPeerName.slice(0, 80) : undefined,
        lanHash:
          typeof o.lanHash === 'string' && /^[0-9a-f]{64}$/.test(o.lanHash) ? o.lanHash : undefined,
        lanSize: typeof o.lanSize === 'number' && o.lanSize > 0 ? Math.floor(o.lanSize) : undefined,
        lanFiles: lanFiles && lanFiles.length > 0 ? lanFiles : undefined
      })
      // Dialog-first extension flow: a plain file / torrent the dialog
      // just confirmed carries per-link headers (User-Agent / Referer /
      // Cookie) from the extension — attach them exactly like
      // addFromExtension did (take consumes the request; a second call
      // for the same URL finds nothing, so headers are never doubled).
      if (res.ok && res.id) {
        const pending = takeExtensionRequest(url)
        if (pending) queue.setExtHeaders(res.id, pending.headers)
      }
      return res
    }
  )
  ipcMain.handle('dovira:downloads:pause', (_e, id: unknown) =>
    typeof id === 'string' ? queue.pause(id) : false
  )
  ipcMain.handle('dovira:downloads:resume', (_e, id: unknown) =>
    typeof id === 'string' ? queue.resume(id) : false
  )
  ipcMain.handle('dovira:downloads:cancel', (_e, id: unknown) =>
    typeof id === 'string' ? queue.cancel(id) : false
  )
  ipcMain.handle('dovira:downloads:remove', (_e, id: unknown, deleteFile: unknown) =>
    typeof id === 'string' ? queue.remove(id, deleteFile === true) : false
  )
  ipcMain.handle('dovira:downloads:addTorrentFile', (_e, path: unknown) =>
    typeof path === 'string' ? queue.addTorrentFile(path) : { ok: false, error: 'invalid-url' }
  )
  ipcMain.handle('dovira:downloads:retry', (_e, id: unknown) =>
    typeof id === 'string' ? queue.retry(id) : false
  )
  // v1.5: SHA-256 verification + batch move-to-category.
  ipcMain.handle('dovira:downloads:verifyChecksum', (_e, id: unknown, expected: unknown) =>
    typeof id === 'string'
      ? queue.verifyChecksum(id, typeof expected === 'string' ? expected : null)
      : {
          ok: false,
          sha256: null,
          expected: null,
          matches: null,
          checkedAt: Date.now(),
          error: 'not-found'
        }
  )
  ipcMain.handle(
    'dovira:downloads:moveToCategory',
    (_e, ids: unknown, category: unknown, moveFile: unknown) =>
      Array.isArray(ids) && typeof category === 'string'
        ? queue.moveToCategory(
            ids.filter((x): x is string => typeof x === 'string'),
            category,
            moveFile === true
          )
        : { updated: 0, fileMoved: 0, failed: 0 }
  )
  // Next-level: pin a download to the top of the queue (persisted).
  ipcMain.handle('dovira:downloads:togglePin', (_e, id: unknown) =>
    typeof id === 'string' ? queue.togglePin(id) : null
  )
  // Next-level: stop a live-stream recording and KEEP the .ts file.
  ipcMain.handle('dovira:downloads:stopRecording', (_e, id: unknown) =>
    typeof id === 'string' ? queue.stopRecording(id) : false
  )
  // Next-level: preview URL for a completed video/audio row — the
  // Local API /preview endpoint (token in the query string, localhost
  // only). Null when the row is not previewable or the API is down.
  ipcMain.handle('dovira:preview:url', (_e, id: unknown) => {
    if (typeof id !== 'string') return null
    const d = queue.get(id)
    if (!d || d.status !== 'completed' || (d.kind !== 'video' && d.kind !== 'audio')) return null
    if (!mimeForPreview(d.savePath)) return null
    const st = deps.localApi.getStatus()
    if (!st.running || !st.port || !st.token) return null
    return `http://127.0.0.1:${st.port}/preview?id=${encodeURIComponent(id)}&token=${encodeURIComponent(st.token)}`
  })
  // v1.3.1: setup-guide video URL — the Local API /setup-guide endpoint
  // (token in the query string, localhost only). Null when the video file
  // is missing or the API is down.
  ipcMain.handle('dovira:setupGuide:url', () => {
    if (!deps.localApi.getSetupGuidePath()) return null
    const st = deps.localApi.getStatus()
    if (!st.running || !st.port || !st.token) return null
    return `http://127.0.0.1:${st.port}/setup-guide?token=${encodeURIComponent(st.token)}`
  })
  // Next-level: channel subscriptions (list / add / remove / check /
  // consume a pending video after its download was added).
  ipcMain.handle('dovira:subscriptions:list', () => deps.subscriptions.list())
  ipcMain.handle('dovira:subscriptions:add', (_e, url: unknown) =>
    typeof url === 'string' ? deps.subscriptions.add(url) : { ok: false, error: 'invalid-url' }
  )
  ipcMain.handle('dovira:subscriptions:remove', (_e, id: unknown) =>
    typeof id === 'string' ? deps.subscriptions.remove(id) : false
  )
  ipcMain.handle('dovira:subscriptions:check', () => deps.subscriptions.checkAll())
  ipcMain.handle('dovira:subscriptions:checkOne', (_e, id: unknown) =>
    typeof id === 'string'
      ? deps.subscriptions.checkOne(id)
      : { ok: false, found: 0, error: 'not-playlist' }
  )
  ipcMain.handle('dovira:subscriptions:consumePending', (_e, id: unknown, videoId: unknown) =>
    typeof id === 'string' && typeof videoId === 'string'
      ? deps.subscriptions.consumePending(id, videoId)
      : null
  )
  ipcMain.handle('dovira:downloads:openFile', (_e, id: unknown) => {
    if (typeof id !== 'string') return false
    const d = queue.get(id)
    if (d && existsSync(d.savePath)) {
      void shell.openPath(d.savePath)
      return true
    }
    return false
  })
  ipcMain.handle('dovira:downloads:showInFolder', (_e, id: unknown) => {
    if (typeof id !== 'string') return false
    const d = queue.get(id)
    if (d) {
      shell.showItemInFolder(d.savePath)
      return true
    }
    return false
  })
  // Issue #4: the duplicate panel's Open folder button for disk-only
  // duplicates (no DB row, so no id) — show the file's folder by path.
  ipcMain.handle('dovira:downloads:showPathInFolder', (_e, path: unknown) => {
    if (typeof path !== 'string' || !existsSync(path)) return false
    shell.showItemInFolder(path)
    return true
  })
  // Issues #1 + #8: the dialog's Retry button passes { force: true } to
  // bypass the fetchInfo cache.
  // Dialog-first extension flow: a pending request for this URL carries
  // per-link cookies/UA/referer — attach them so login-walled videos
  // resolve in the dialog exactly like the old auto-add path did.
  ipcMain.handle('dovira:info:fetch', (_e, url: unknown, opts: unknown) => {
    if (typeof url !== 'string') return { ok: false, error: 'invalid-url' }
    const pending = peekExtensionRequest(url)
    const netOverride = pending
      ? {
          cookiesFile: pending.cookiesFile,
          userAgent: pending.userAgent,
          referer: pending.referer
        }
      : undefined
    return queue.fetchInfo(url, netOverride, {
      force: (opts as { force?: unknown } | null)?.force === true
    })
  })
  ipcMain.handle('dovira:downloads:addWithOptions', (_e, opts: unknown) => {
    if (opts === null || typeof opts !== 'object' || Array.isArray(opts)) {
      return { ok: false, error: 'invalid-url' }
    }
    const o = opts as AddOptions
    // Dialog-first extension flow: the dialog was opened by an extension
    // send — merge its per-link cookies/UA/referer so the download runs
    // with the browser's session, exactly like addFromExtension did.
    // take() consumes the request, so a repeated submit cannot reuse a
    // temp cookies file the queue already owns (or deleted).
    if (typeof o.url === 'string') {
      const pending = takeExtensionRequest(o.url)
      if (pending) {
        o.extCookiesFile = pending.cookiesFile ?? undefined
        o.userAgent = pending.userAgent ?? undefined
        o.referer = pending.referer ?? undefined
      }
    }
    return queue.addWithOptions(o)
  })
  // Phase 7 (v1.0): Smart features — main re-validates every input
  // (settings are the source of truth for folders/template/switches).
  ipcMain.handle('dovira:smart:categorize', (_e, input: unknown) => {
    if (input === null || typeof input !== 'object' || Array.isArray(input)) {
      return { category: 'Others', folder: settings.get().downloadDir }
    }
    const i = input as {
      filename?: unknown
      kind?: unknown
      site?: unknown
      duration?: unknown
      ytCategory?: unknown
    }
    return queue.smartCategorize({
      filename: typeof i.filename === 'string' ? i.filename : 'download',
      kind: i.kind === 'video' || i.kind === 'audio' || i.kind === 'file' ? i.kind : undefined,
      site: typeof i.site === 'string' ? i.site : null,
      duration: typeof i.duration === 'number' ? i.duration : null,
      ytCategory: typeof i.ytCategory === 'string' ? i.ytCategory : null
    })
  })
  ipcMain.handle('dovira:smart:suggestName', (_e, input: unknown) => {
    if (input === null || typeof input !== 'object' || Array.isArray(input)) {
      return { name: 'download' }
    }
    const i = input as {
      filename?: unknown
      title?: unknown
      height?: unknown
      uploader?: unknown
    }
    return queue.smartSuggestName({
      filename: typeof i.filename === 'string' ? i.filename : 'download',
      title: typeof i.title === 'string' ? i.title : null,
      height: typeof i.height === 'number' ? i.height : null,
      uploader: typeof i.uploader === 'string' ? i.uploader : null
    })
  })
  ipcMain.handle('dovira:smart:checkDuplicate', (_e, input: unknown) => {
    if (input === null || typeof input !== 'object' || Array.isArray(input)) {
      return { duplicate: false }
    }
    const i = input as {
      url?: unknown
      filename?: unknown
      saveDir?: unknown
      totalBytes?: unknown
      remoteId?: unknown
      formatId?: unknown
      kind?: unknown
    }
    return queue.checkDuplicate({
      url: typeof i.url === 'string' ? i.url : '',
      filename: typeof i.filename === 'string' ? i.filename : '',
      saveDir: typeof i.saveDir === 'string' ? i.saveDir : settings.get().downloadDir,
      totalBytes: typeof i.totalBytes === 'number' ? i.totalBytes : null,
      remoteId: typeof i.remoteId === 'string' ? i.remoteId : null,
      formatId: typeof i.formatId === 'string' ? i.formatId : null,
      // v1.6: kind-aware duplicate check.
      kind: i.kind === 'video' || i.kind === 'audio' || i.kind === 'file' ? i.kind : null
    })
  })
  ipcMain.handle('dovira:smart:testLocalModel', () => queue.testLocalModel())
  // ---------------------------------------------------------------
  // v1.8 (Signature core): budget, AI rules, publisher verify,
  // clean rename, category suggestion, RPC.
  // ---------------------------------------------------------------
  ipcMain.handle('dovira:budget:status', () => queue.budgetStatus())
  ipcMain.handle('dovira:smart:parseRule', (_e, text: unknown) =>
    queue.parseRule(typeof text === 'string' ? text.slice(0, 2000) : '')
  )
  ipcMain.handle('dovira:smart:applyRule', (_e, rule: unknown, items: unknown) => {
    // Re-validate the rule through the same clamp the model merge
    // uses — renderer input is never trusted as-is.
    const clean: BatchRule = mergeModelRule(emptyRule(), rule)
    const list: RuleItem[] = Array.isArray(items)
      ? items
          .filter(
            (i): i is Record<string, unknown> =>
              i !== null && typeof i === 'object' && !Array.isArray(i)
          )
          .slice(0, 2000)
          .map((i) => ({
            id: typeof i.id === 'string' ? i.id : '',
            title: typeof i.title === 'string' ? i.title.slice(0, 500) : '',
            heights: Array.isArray(i.heights)
              ? i.heights.filter((h): h is number => typeof h === 'number' && h > 0).slice(0, 32)
              : undefined,
            sizeBytes: typeof i.sizeBytes === 'number' ? i.sizeBytes : null,
            ext: typeof i.ext === 'string' ? i.ext.slice(0, 16) : null,
            kind:
              i.kind === 'video' || i.kind === 'audio' || i.kind === 'file' ? i.kind : undefined,
            subtitleLangs: Array.isArray(i.subtitleLangs)
              ? i.subtitleLangs.filter((x): x is string => typeof x === 'string').slice(0, 64)
              : undefined,
            autoCaptionLangs: Array.isArray(i.autoCaptionLangs)
              ? i.autoCaptionLangs.filter((x): x is string => typeof x === 'string').slice(0, 64)
              : undefined,
            durationSec: typeof i.durationSec === 'number' ? i.durationSec : null
          }))
      : []
    return queue.applyRule(clean, list)
  })
  ipcMain.handle('dovira:smart:setGeminiKey', (_e, key: unknown) => {
    const value = typeof key === 'string' ? key.trim().slice(0, 256) : ''
    storeSecret(settings, secretCrypto, GEMINI_KEY_KEYS, value)
    return { set: value.length > 0 }
  })
  ipcMain.handle('dovira:smart:geminiKeyStatus', () => ({
    set: loadSecret(settings, secretCrypto, GEMINI_KEY_KEYS).length > 0
  }))
  ipcMain.handle('dovira:downloads:verifyPublisher', (_e, id: unknown) =>
    typeof id === 'string'
      ? queue.verifyPublisher(id)
      : { ok: false, outcome: 'not-found', publisherSha256: null, sha256: null }
  )
  ipcMain.handle('dovira:downloads:applyCleanRename', (_e, id: unknown) =>
    typeof id === 'string' ? queue.applyCleanRename(id) : { ok: false, error: 'not-found' }
  )
  ipcMain.handle('dovira:downloads:undoCleanRename', (_e, id: unknown) =>
    typeof id === 'string' ? queue.undoCleanRename(id) : { ok: false, error: 'not-found' }
  )
  ipcMain.handle('dovira:downloads:dismissRename', (_e, id: unknown) =>
    typeof id === 'string' ? queue.dismissRenameSuggestion(id) : false
  )
  ipcMain.handle('dovira:downloads:acceptCategory', (_e, id: unknown) =>
    typeof id === 'string' ? queue.acceptCategorySuggestion(id) : false
  )
  ipcMain.handle('dovira:downloads:dismissCategory', (_e, id: unknown) =>
    typeof id === 'string' ? queue.dismissCategorySuggestion(id) : false
  )
  ipcMain.handle('dovira:rpc:status', () => deps.getRpcStatus())
  ipcMain.handle('dovira:rpc:regenerate', () => deps.regenerateRpcToken())
  // v1.9: LAN hostel cache (Settings > LAN sharing + Add-dialog chip
  // + drawer QR share). Inputs re-validated; peer ids are instance
  // ids (never paths), hosts must parse as host:port.
  ipcMain.handle('dovira:lan:status', () => deps.lanManager.status())
  ipcMain.handle('dovira:lan:pairStart', (_e, hostPort: unknown) => {
    if (typeof hostPort !== 'string') return { ok: false, error: 'invalid' }
    const hp = parseHostPort(hostPort.trim())
    if (!hp) return { ok: false, error: 'invalid' }
    return deps.lanManager.pairStart(hp.host, hp.port)
  })
  ipcMain.handle('dovira:lan:pairAccept', (_e, id: unknown) =>
    typeof id === 'string' && id.length <= 64
      ? deps.lanManager.pairAccept(id)
      : { ok: false, error: 'invalid' }
  )
  ipcMain.handle('dovira:lan:pairReject', (_e, id: unknown) =>
    typeof id === 'string' && id.length <= 64 ? deps.lanManager.pairReject(id) : false
  )
  ipcMain.handle('dovira:lan:revoke', (_e, id: unknown) =>
    typeof id === 'string' && id.length <= 64 ? deps.lanManager.revokePeer(id) : false
  )
  ipcMain.handle('dovira:lan:lookup', (_e, url: unknown, sha: unknown) =>
    typeof url === 'string'
      ? deps.lanManager.lookup(url.slice(0, 4096), typeof sha === 'string' ? sha : null)
      : null
  )
  ipcMain.handle('dovira:lan:lookupTorrent', (_e, id: unknown) => {
    if (typeof id !== 'string') return null
    const d = queue.getDownload(id)
    return d ? deps.lanManager.lookupTorrent(d) : null
  })
  ipcMain.handle('dovira:lan:browse', (_e, id: unknown) =>
    typeof id === 'string' && id.length <= 64 ? deps.lanManager.browse(id) : null
  )
  ipcMain.handle('dovira:lan:createShare', (_e, id: unknown, minutes: unknown) =>
    typeof id === 'string'
      ? deps.lanManager.createShare(
          id,
          typeof minutes === 'number' ? Math.min(1440, Math.max(1, Math.floor(minutes))) : 60
        )
      : null
  )
  ipcMain.handle('dovira:lan:shareStatus', (_e, id: unknown) =>
    typeof id === 'string' ? deps.lanManager.shareStatus(id) : null
  )
  ipcMain.handle('dovira:lan:stopShare', (_e, id: unknown) =>
    typeof id === 'string' ? deps.lanManager.stopShare(id) : false
  )
  // v2.0: Study pack (optional module — every handler refuses
  // while Study mode is off; inputs re-validated, sizes capped).
  ipcMain.handle('dovira:study:status', () => deps.studyManager.status())
  ipcMain.handle('dovira:study:planCourse', (_e, url: unknown) =>
    typeof url === 'string' && url.length <= 4096
      ? deps.studyManager.planCourseFromUrl(url)
      : { ok: false, error: 'invalid-url' }
  )
  ipcMain.handle(
    'dovira:study:addCourse',
    (_e, url: unknown, selected: unknown, opts: unknown) => {
      if (typeof url !== 'string' || url.length > 4096) return { ok: false, error: 'invalid-url' }
      const indexes = Array.isArray(selected)
        ? selected.filter((n): n is number => typeof n === 'number' && n >= 1 && n <= 5000).slice(0, 500)
        : null
      const o = (opts ?? {}) as { quality?: unknown; subtitles?: unknown }
      return deps.studyManager.addCourseFromUrl(url, indexes, {
        quality: typeof o.quality === 'string' ? o.quality.slice(0, 8) : undefined,
        subtitles: typeof o.subtitles === 'boolean' ? o.subtitles : undefined
      })
    }
  )
  ipcMain.handle('dovira:study:listCourses', () => deps.studyManager.listCourses())
  ipcMain.handle('dovira:study:resumeCourse', (_e, id: unknown) =>
    typeof id === 'string' && id.length <= 64
      ? deps.studyManager.resumeCourse(id)
      : { ok: false, error: 'invalid' }
  )
  ipcMain.handle('dovira:study:removeCourse', (_e, id: unknown) =>
    typeof id === 'string' && id.length <= 64
      ? deps.studyManager.removeCourse(id)
      : { ok: false }
  )
  ipcMain.handle('dovira:study:searchTranscript', (_e, url: unknown, query: unknown) =>
    typeof url === 'string' && url.length <= 4096 && typeof query === 'string'
      ? deps.studyManager.searchTranscript(url, query.slice(0, 200))
      : { ok: false, error: 'invalid-url', matches: [] }
  )
  ipcMain.handle('dovira:study:addClip', (_e, url: unknown, start: unknown, end: unknown) =>
    typeof url === 'string' &&
    url.length <= 4096 &&
    typeof start === 'number' &&
    typeof end === 'number' &&
    start >= 0 &&
    end > start &&
    end - start <= 6 * 3600
      ? deps.studyManager.addClip(url, start, end)
      : { ok: false, error: 'invalid' }
  )
  ipcMain.handle('dovira:study:translate', (_e, id: unknown) =>
    typeof id === 'string' ? deps.studyManager.translateDownload(id) : { ok: false, error: 'invalid' }
  )
  ipcMain.handle('dovira:study:readNotes', (_e, id: unknown) =>
    typeof id === 'string' ? deps.studyManager.readNotes(id) : { ok: false, error: 'invalid' }
  )
  ipcMain.handle('dovira:study:exportAnki', (_e, target: unknown) => {
    const t = (target ?? {}) as { courseId?: unknown; downloadId?: unknown }
    return deps.studyManager.exportAnki({
      courseId: typeof t.courseId === 'string' ? t.courseId.slice(0, 64) : undefined,
      downloadId: typeof t.downloadId === 'string' ? t.downloadId.slice(0, 64) : undefined
    })
  })
  // AI Assistant (post-v1.0, v1.1.0): one question → structured answer.
  // Main re-validates the input; the question is capped at 500 chars.
  ipcMain.handle('dovira:assistant:ask', (_e, question: unknown) =>
    typeof question === 'string'
      ? queue.askAssistant(question.slice(0, 500))
      : { intent: 'fallback', source: 'rules', lines: [{ key: 'assistant.fallback' }] }
  )
  const engineSpecs = (): EngineSpec[] => [
    { name: 'aria2', path: deps.aria2Binary, getVersion: getAria2Version },
    { name: 'yt-dlp', path: deps.ytDlpBinary, getVersion: getYtDlpVersion },
    { name: 'ffmpeg', path: deps.ffmpegBinary, getVersion: getFfmpegVersion },
    { name: 'deno', path: deps.denoBinary, getVersion: getDenoVersion }
  ]
  ipcMain.handle('dovira:engines:list', async (_e, checkForUpdates: unknown) =>
    listEngines(engineSpecs(), checkForUpdates === true)
  )
  // Engine versions never change during a run — except when the app itself
  // updates yt-dlp, which invalidates this cache (see engines:update).
  // The status bar refreshes app:info every 5s for disk space, so resolving
  // the four --version spawns on every call meant ~2,900 pointless process
  // spawns an hour AND a standing EBUSY race with the engine auto-update:
  // a --version child locks yt-dlp.exe exactly when the updater renames it
  // (live-proven 2026-11-24). Cache the versions; disk space + download
  // dir stay live on every call.
  let cachedEngineVersions: {
    aria2Version: string | null
    ytDlpVersion: string | null
    ffmpegVersion: string | null
    denoVersion: string | null
  } | null = null
  ipcMain.handle('dovira:engines:update', async (_e, name: unknown) => {
    if (name !== 'yt-dlp') return { ok: false, error: 'not-supported' }
    const result = await updateYtDlp(deps.binDir)
    if (result.ok) {
      cachedEngineVersions = null
      // Security: the new binary's hash becomes the known-good one, so
      // the startup integrity check never mistakes our own update for
      // tampering. Best-effort — a failure here only costs a warning.
      try {
        const hash = await sha256File(join(deps.binDir, ENGINE_FILES['yt-dlp']))
        recordEngineHashOverride(deps.userData, 'yt-dlp', hash)
      } catch {
        // Best effort — the next startup check may warn once.
      }
    }
    return result
  })
  ipcMain.handle('dovira:settings:get', () => sanitizeSettings(settings.get()))
  ipcMain.handle('dovira:settings:set', (_e, patch: unknown) => {
    if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) {
      return sanitizeSettings(settings.get())
    }
    // v1.8: secret fields are write-only through their dedicated
    // handlers — a settings patch must never wipe or set them.
    const clean = { ...(patch as Record<string, unknown>) }
    delete clean.geminiApiKey
    delete clean.geminiApiKeyEncrypted
    delete clean.rpcToken
    delete clean.rpcTokenEncrypted
    const next = settings.update(clean as Partial<Settings>)
    deps.onSettingsChanged(next)
    return sanitizeSettings(next)
  })
  // Phase 3: cookies file picker (Netscape cookies.txt).
  ipcMain.handle('dovira:pickCookiesFile', async () => {
    const win = deps.getMainWindow()
    const options: OpenDialogOptions = {
      properties: ['openFile'],
      filters: [{ name: 'Cookies file', extensions: ['txt'] }]
    }
    const res = win
      ? await dialog.showOpenDialog(win, options)
      : await dialog.showOpenDialog(options)
    return res.canceled ? null : (res.filePaths[0] ?? null)
  })
  // Phase 4: batch import — read a .txt of URLs in main, return the lines
  // (http(s) + magnet: only, trimmed, de-duped, max 200).
  ipcMain.handle('dovira:batch:importFile', async () => {
    const win = deps.getMainWindow()
    const options: OpenDialogOptions = {
      properties: ['openFile'],
      filters: [{ name: 'Text file', extensions: ['txt'] }]
    }
    const res = win
      ? await dialog.showOpenDialog(win, options)
      : await dialog.showOpenDialog(options)
    if (res.canceled || !res.filePaths[0]) return { ok: false, urls: [] as string[] }
    try {
      const text = readFileSync(res.filePaths[0], 'utf-8')
      const seen = new Set<string>()
      const urls: string[] = []
      for (const line of text.split(/\r?\n/)) {
        const u = line.trim()
        if (!u || seen.has(u) || urls.length >= 200) continue
        if (u.startsWith('magnet:') || u.startsWith('http://') || u.startsWith('https://')) {
          seen.add(u)
          urls.push(u)
        }
      }
      return { ok: true, urls }
    } catch {
      return { ok: false, urls: [] as string[] }
    }
  })
  // Phase 4: thumbnail-only download.
  ipcMain.handle('dovira:downloads:addThumbnailOnly', (_e, url: unknown, saveDir: unknown) =>
    typeof url === 'string'
      ? queue.addThumbnailOnly(url, typeof saveDir === 'string' ? saveDir : undefined)
      : { ok: false, error: 'invalid-url' }
  )
  // Phase 7: per-download speed limit (KB/s, 0 = use the global limit).
  ipcMain.handle('dovira:downloads:setSpeedLimit', (_e, id: unknown, kbps: unknown) =>
    typeof id === 'string' && typeof kbps === 'number'
      ? queue.setDownloadSpeedLimit(id, kbps)
      : false
  )
  // v1.6 (Resilience): per-task connection tuner, name-conflict
  // resolution, relink, and yt-dlp impersonation status.
  ipcMain.handle('dovira:downloads:setConnections', (_e, id: unknown, n: unknown) =>
    typeof id === 'string' && typeof n === 'number' ? queue.setDownloadConnections(id, n) : false
  )
  ipcMain.handle(
    'dovira:downloads:resolveNameConflict',
    (_e, id: unknown, choice: unknown, applyToAll: unknown) =>
      typeof id === 'string' && (choice === 'overwrite' || choice === 'rename' || choice === 'skip')
        ? queue.resolveNameConflict(id, choice, applyToAll === true)
        : { ok: false, resolved: 0, error: 'invalid' }
  )
  // v1.7: torrent file selection (confirm/cancel/reopen). Inputs are
  // validated strictly — indexes are positive integers, priorities
  // are 'normal' | 'high' keyed by index strings.
  ipcMain.handle(
    'dovira:downloads:confirmTorrentSelection',
    (_e, id: unknown, selected: unknown, priorities: unknown) => {
      if (typeof id !== 'string' || !Array.isArray(selected)) {
        return { ok: false, error: 'invalid' }
      }
      const sel = selected.filter(
        (n): n is number => typeof n === 'number' && Number.isInteger(n) && n > 0
      )
      const prio: Record<string, 'normal' | 'high'> = {}
      if (priorities !== null && typeof priorities === 'object' && !Array.isArray(priorities)) {
        for (const [k, v] of Object.entries(priorities as Record<string, unknown>)) {
          if (/^\d+$/.test(k) && (v === 'normal' || v === 'high')) prio[k] = v
        }
      }
      return queue.confirmTorrentSelection(id, sel, prio)
    }
  )
  ipcMain.handle('dovira:downloads:cancelTorrentSelection', (_e, id: unknown) =>
    typeof id === 'string' ? queue.cancelTorrentSelection(id) : false
  )
  ipcMain.handle('dovira:downloads:reopenTorrentSelection', (_e, id: unknown) =>
    typeof id === 'string' ? queue.reopenTorrentSelection(id) : false
  )
  ipcMain.handle('dovira:downloads:relink', (_e, id: unknown, url: unknown, force: unknown) =>
    typeof id === 'string' && typeof url === 'string'
      ? queue.relink(id, url, { force: force === true })
      : { ok: false, error: 'invalid-url' }
  )
  ipcMain.handle('dovira:engines:impersonate', async () => deps.getImpersonateStatus())
  // Phase 7: site grabber — scan a page for downloadable links, then queue
  // the selected ones as normal plain-file downloads.
  ipcMain.handle('dovira:grabber:scan', (_e, url: unknown): Promise<GrabberScanResult> =>
    typeof url === 'string'
      ? scanPage(url)
      : Promise.resolve({
          ok: false,
          pageUrl: '',
          title: null,
          items: [],
          error: 'invalid-url'
        })
  )
  ipcMain.handle('dovira:grabber:add', (_e, urls: unknown) =>
    Array.isArray(urls) && urls.every((u) => typeof u === 'string')
      ? queue.addMany(urls as string[])
      : { added: 0, failed: 0, ids: [] as string[] }
  )
  // Phase 4: delete the download archive (userData/download-archive.txt).
  // Returns true when a file was actually removed.
  ipcMain.handle('dovira:settings:clearArchive', () => {
    const archivePath = join(app.getPath('userData'), 'download-archive.txt')
    try {
      if (existsSync(archivePath)) {
        unlinkSync(archivePath)
        return true
      }
      return false
    } catch {
      return false
    }
  })
  // Phase 3: History — missing files, re-download, clear (records only).
  ipcMain.handle('dovira:history:missing', () => queue.historyMissing())
  ipcMain.handle('dovira:history:redownload', (_e, id: unknown) =>
    typeof id === 'string' ? queue.redownload(id) : { ok: false, error: 'unknown' }
  )
  ipcMain.handle('dovira:history:clear', () => ({ removed: queue.clearHistory() }))
  // Phase 3: queue reorder.
  ipcMain.handle('dovira:downloads:moveToTop', (_e, id: unknown) =>
    typeof id === 'string' ? queue.moveToTop(id) : false
  )
  ipcMain.handle('dovira:downloads:reorder', (_e, id: unknown, beforeId: unknown) =>
    typeof id === 'string'
      ? queue.reorder(id, beforeId === null ? null : typeof beforeId === 'string' ? beforeId : null)
      : false
  )
  // Phase 3: scheduler.
  ipcMain.handle('dovira:scheduler:status', () => deps.scheduler.getStatus())
  ipcMain.handle('dovira:scheduler:cancel', () => {
    deps.scheduler.cancelCountdown()
    return true
  })
  // Phase 6: app auto-update — the renderer drives check / download /
  // install; state changes arrive as 'dovira:update:state' events.
  ipcMain.handle('dovira:update:state', (): AppUpdateState => deps.updater.getState())
  ipcMain.handle('dovira:update:check', (): Promise<AppUpdateState> => deps.updater.check())
  ipcMain.handle('dovira:update:download', (): Promise<AppUpdateState> => deps.updater.download())
  ipcMain.handle('dovira:update:install', (): boolean => deps.updater.install())
  // Phase 5: browser extension pairing — status (running/port/token)
  // and token regeneration. The token is shown in Settings so the user
  // can copy it into the extension's options page.
  ipcMain.handle('dovira:extension:status', (): ExtensionApiStatus => deps.localApi.getStatus())
  ipcMain.handle('dovira:extension:regenerateToken', (): string => deps.localApi.regenerateToken())
  // Dialog-first extension flow: the renderer pulls the pending
  // request once at startup (a send that arrived before the renderer
  // mounted) and discards it when the user cancels the dialog — the
  // temp cookies file is deleted with it, since no download started.
  ipcMain.handle('dovira:extension:pending', () => peekAnyExtensionRequest())
  ipcMain.handle('dovira:extension:dismiss', (_e, url: unknown) => {
    if (typeof url === 'string') discardExtensionRequest(url)
    return true
  })
  // v1.2.0: guided setup + diagnostics.
  ipcMain.handle('dovira:diagnostics:run', async () => {
    const s = settings.get()
    return runDiagnostics({
      localApi: deps.localApi,
      aria2: deps.aria2,
      aria2Binary: deps.aria2Binary,
      ytDlpBinary: deps.ytDlpBinary,
      downloadDir: s.downloadDir,
      freeBytes: diskFreeBytes(s.downloadDir),
      isWindows: process.platform === 'win32',
      binaries: deps.engineBinaries,
      userData: deps.userData,
      lastEngineAutoUpdate: deps.getLastEngineAutoUpdate()
    })
  })
  // v1.2.0: the built extension folder the user loads unpacked in Chrome.
  ipcMain.handle('dovira:extension:folderPath', () =>
    getExtensionDir(app.getAppPath(), process.resourcesPath)
  )
  // Next-level: ONE-CLICK PAIRING — opens the extension's own Options
  // page in the default browser with the token in the URL
  // (options.html?token=…). The token goes ONLY to the extension's own
  // chrome-extension:// / moz-extension:// options page — never to any
  // website. The URL was validated when the extension reported it
  // (Local API /status ping) and is validated again here; when the
  // extension has not checked in yet there is nothing to open
  // ('not-seen'). The Options page strips the token from the URL as
  // soon as it saves it, so it never lingers in history.
  ipcMain.handle('dovira:extension:pair', () => {
    const st = deps.localApi.getStatus()
    const base = st.extensionOptionsUrl
    if (!base || !st.token) return { ok: false, error: 'not-seen' }
    const ok =
      (base.startsWith('chrome-extension://') || base.startsWith('moz-extension://')) &&
      base.split('?')[0].endsWith('/options.html')
    if (!ok) return { ok: false, error: 'not-seen' }
    const url = `${base.split('?')[0]}?token=${encodeURIComponent(st.token)}`
    void shell.openExternal(url)
    return { ok: true }
  })
  ipcMain.handle('dovira:extension:openFolder', () => {
    const dir = getExtensionDir(app.getAppPath(), process.resourcesPath)
    if (!dir) return false
    void shell.openPath(dir)
    return true
  })
  // Cobalt-inspired Local API docs (docs/local-api.md) — linked from
  // Settings > Setup & diagnostics. The URL is a constant: the handler
  // never opens an arbitrary link.
  ipcMain.handle('dovira:docs:openLocalApi', () => {
    void shell.openExternal('https://github.com/Khalid635/dovira/blob/main/docs/local-api.md')
    return true
  })
  // Engine versions are cached (see above) — only disk space and the
  // download dir are re-read on every call. The four --version spawns used
  // to run on every call (sequentially, then in parallel); the status bar
  // calls this every 5s, so that was ~2,900 pointless spawns an hour.
  // Safe: runVersion never rejects (null on error).
  ipcMain.handle('dovira:app:info', async () => {
    if (!cachedEngineVersions) {
      const [aria2Version, ytDlpVersion, ffmpegVersion, denoVersion] = await Promise.all([
        deps.aria2Binary ? getAria2Version(deps.aria2Binary) : Promise.resolve(null),
        deps.ytDlpBinary ? getYtDlpVersion(deps.ytDlpBinary) : Promise.resolve(null),
        deps.ffmpegBinary ? getFfmpegVersion(deps.ffmpegBinary) : Promise.resolve(null),
        deps.denoBinary ? getDenoVersion(deps.denoBinary) : Promise.resolve(null)
      ])
      cachedEngineVersions = { aria2Version, ytDlpVersion, ffmpegVersion, denoVersion }
    }
    return {
      version: app.getVersion(),
      electronVersion: process.versions.electron ?? '',
      chromeVersion: process.versions.chrome ?? '',
      nodeVersion: process.versions.node ?? '',
      ...cachedEngineVersions,
      downloadDir: settings.get().downloadDir,
      diskFreeBytes: diskFreeBytes(settings.get().downloadDir)
    }
  })
  ipcMain.handle('dovira:pickFolder', async () => {
    const win = deps.getMainWindow()
    const options: OpenDialogOptions = { properties: ['openDirectory', 'createDirectory'] }
    const res = win
      ? await dialog.showOpenDialog(win, options)
      : await dialog.showOpenDialog(options)
    return res.canceled ? null : (res.filePaths[0] ?? null)
  })

  // Forward queue events to the window; show a Windows toast on completion.
  queue.on('progress', (p) => {
    for (const w of BrowserWindow.getAllWindows()) {
      w.webContents.send('dovira:download:progress', p)
    }
  })
  queue.on('status', (s) => {
    for (const w of BrowserWindow.getAllWindows()) {
      w.webContents.send('dovira:download:status', s)
    }
    if (s.status === 'completed' && Notification.isSupported()) {
      const d = queue.get(s.id)
      if (d) {
        try {
          const n = new Notification({ title: 'DOVIRA', body: `Download complete: ${d.filename}` })
          n.on('click', () => shell.showItemInFolder(d.savePath))
          n.show()
        } catch {
          // Notifications must never break the download flow.
        }
      }
    }
  })
  queue.on('toast', (t) => {
    for (const w of BrowserWindow.getAllWindows()) {
      w.webContents.send('dovira:toast', t)
    }
  })
}
