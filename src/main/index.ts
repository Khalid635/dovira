import { app, shell, BrowserWindow, dialog, safeStorage, session } from 'electron'
import { join, dirname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import icon from '../../resources/icon.png?asset'
import { DoviraDb } from './db.ts'
import { SettingsManager } from './settings.ts'
import type {
  EngineAutoUpdateStatus,
  ExtensionDownloadRequest,
  Settings,
  StatusEvent
} from './types.ts'
import { Aria2Manager } from './engines/aria2.ts'
import { YtDlpManager, pickImpersonateTarget } from './engines/ytdlp.ts'
import { QueueManager } from './queue.ts'
import { SchedulerManager } from './scheduler.ts'
import { TrayManager } from './tray.ts'
import { ClipboardWatcher } from './clipboard.ts'
import { registerIpc } from './ipc.ts'
import { LocalApiServer } from './localApi.ts'
import { RpcServer } from './rpcServer.ts'
import { LanManager } from './lan/lanManager.ts'
import { StudyManager } from './study/studyManager.ts'
import { loadOrCreateRpcToken, regenerateRpcToken } from './secretStore.ts'
import type { TokenCrypto } from './tokenStore.ts'
import type { RpcStatus } from './types.ts'
import { SubscriptionManager } from './smart/subscriptions.ts'
import {
  findBinary,
  ensureExecutable,
  ENGINE_FILES,
  platformDirName,
  currentPlatform,
  getSetupGuideVideoPath
} from './util/paths.ts'
import { bringToFront } from './util/bringToFront.ts'
import { isAllowedAppNavigation, isSafeExternalUrl } from './util/navigationGuard.ts'
import { applyAutoStart, isAutoLaunched } from './util/autoStart.ts'
import {
  getExpectedBinaryHashes,
  loadEngineHashOverrides,
  recordEngineHashOverride,
  verifyEngineBinaries
} from './security.ts'
import { AppUpdater } from './updater.ts'
import { ProgressWindowManager } from './progressWindows.ts'
import { adoptOfficialYtDlp, getYtDlpVersion, updateYtDlpIfOutdated } from './engines/versions.ts'
import { initLogger, logMain } from './logger.ts'

let mainWindow: BrowserWindow | null = null
let db: DoviraDb | null = null
/** Module-level alias so createWindow's close-to-tray guard can read settings. */
let settingsManager: SettingsManager | null = null
let queue: QueueManager | null = null
let aria2: Aria2Manager | null = null
let scheduler: SchedulerManager | null = null
let tray: TrayManager | null = null
let clipboardWatcher: ClipboardWatcher | null = null
/** Phase 5: Local API for the browser extension (127.0.0.1 + token). */
let localApi: LocalApiServer | null = null
/** v1.8: aria2-compatible JSON-RPC server (off unless enabled). */
let rpcServer: RpcServer | null = null
/** v1.9: LAN hostel cache manager (inert while sharing is off). */
let lanManager: LanManager | null = null
/** v2.0: Study-pack manager (inert while Study mode is off). */
let studyManager: StudyManager | null = null
let rpcUserData = ''

/** safeStorage adapter (DPAPI on Windows) — same shape as localApi's. */
function makeTokenCrypto(): TokenCrypto {
  return {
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
}

/**
 * v1.8: start/stop the RPC server to match Settings. Writes the
 * discovery file (rpc.json in userData) the CLI reads; removes it
 * when the server stops so a stale file never points at a dead port.
 */
async function syncRpcServer(s: Settings): Promise<void> {
  if (!settingsManager || !queue) return
  const discoveryPath = join(rpcUserData, 'rpc.json')
  if (!s.rpcEnabled) {
    if (rpcServer) {
      await rpcServer.stop()
      rpcServer = null
      logMain('info', 'rpc: server stopped (disabled in Settings)')
    }
    try {
      rmSync(discoveryPath, { force: true })
    } catch {
      // Stale discovery file is harmless — the CLI fails to connect.
    }
    return
  }
  const token = loadOrCreateRpcToken(settingsManager, makeTokenCrypto())
  const host = s.rpcLanEnabled ? '0.0.0.0' : '127.0.0.1'
  if (!rpcServer) {
    rpcServer = new RpcServer({ queue: queue.rpcPort(), token, version: app.getVersion() })
  } else {
    rpcServer.setToken(token)
  }
  try {
    const port = await rpcServer.start(17541, host)
    writeFileSync(
      discoveryPath,
      JSON.stringify({ port, token, host: s.rpcLanEnabled ? 'lan' : '127.0.0.1' }, null, 2),
      { mode: 0o600 }
    )
    logMain('info', `rpc: listening on ${host}:${port} (token auth on)`)
  } catch (err) {
    logMain('error', `rpc: could not start — ${(err as Error).message}`)
  }
}

/** v1.8: RPC status for Settings > Automation. */
function rpcStatus(): RpcStatus {
  const s = settingsManager?.get()
  return {
    running: rpcServer?.running ?? false,
    port: rpcServer?.port ?? null,
    token:
      s?.rpcEnabled && settingsManager
        ? loadOrCreateRpcToken(settingsManager, makeTokenCrypto())
        : '',
    lanEnabled: s?.rpcLanEnabled ?? false
  }
}
/** Phase 6: app auto-update (electron-updater + GitHub Releases). */
let updater: AppUpdater | null = null
/** Last engine auto-update attempt this session (startup check or self-heal) — shown in Diagnostics, null until the first attempt. */
let lastEngineAutoUpdate: EngineAutoUpdateStatus | null = null
/** True once a real quit is in progress — the close-to-tray guard must not block it. */
let quitting = false
/**
 * True when this launch came from the Windows login item — the main
 * window starts hidden to the tray instead of popping up on login.
 * A normal manual launch shows the window as before.
 */
const autoLaunched = isAutoLaunched()
/**
 * v1.4.1: IDM-style progress windows — one small window per download,
 * opened automatically when a download starts. The factory is the
 * createProgressWindow function below (hoisted, so this reference is
 * safe at module level).
 */
const progressWindows = new ProgressWindowManager((id) => createProgressWindow(id))

/**
 * Renderer Content-Security-Policy — keep in sync with the meta tag in
 * src/renderer/index.html. The renderer makes no network calls itself
 * (no fetch/WebSocket), loads thumbnails over https, and uses React
 * inline styles, so: no frames/objects/workers, scripts self-only,
 * styles self + inline, images self/data/https, connections self-only.
 */
const RENDERER_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; media-src 'self' http://127.0.0.1:*; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-src 'none'; worker-src 'none'"

/**
 * Phase 3: apply the settings that live outside the renderer — auto-start
 * (always on, see autoStart.ts) and clipboard watch. Called once at
 * startup and after every settings:set.
 */
function applyRuntimeSettings(s: Settings): void {
  // Auto-start is ALWAYS ON (Khalid's decision 2026-11-24): no toggle
  // anywhere in Settings. Re-applied on every settings change, so a
  // deleted Run entry is restored on the next startup or settings save.
  // The only escape hatch is Windows itself (Task Manager → Startup).
  if (applyAutoStart(app)) {
    logMain('info', 'auto-start: login item on (willLaunchAtLogin=true)')
  } else {
    logMain('error', 'auto-start: could not apply login item')
  }
  if (clipboardWatcher) {
    if (s.clipboardWatch && !clipboardWatcher.isRunning()) clipboardWatcher.start()
    else if (!s.clipboardWatch && clipboardWatcher.isRunning()) clipboardWatcher.stop()
  }
  // Phase 7: a changed global speed limit applies to running aria2
  // downloads immediately (and to yt-dlp ones on resume). applySpeedLimits
  // is a no-op when nothing is downloading, so calling it on every
  // settings change is cheap.
  if (queue) void queue.applySpeedLimits()
  // v1.8: RPC server follows its Settings toggles (start/stop/bind).
  void syncRpcServer(s)
  // v1.9: LAN sharing follows its Settings toggles (server/discovery).
  if (lanManager) void lanManager.sync(s)
}

/**
 * Pin a window to the app entry page and gate what may leave the app:
 * window-open requests and navigations to plain http(s) go to the
 * user's browser, everything else (file:, custom schemes, other local
 * paths) is refused. Programmatic loadFile/loadURL calls do not emit
 * will-navigate, so the initial load is unaffected.
 */
function guardWindowNavigation(win: BrowserWindow): void {
  const entryUrl =
    is.dev && process.env['ELECTRON_RENDERER_URL']
      ? process.env['ELECTRON_RENDERER_URL']
      : pathToFileURL(join(__dirname, '../renderer/index.html')).href

  win.webContents.setWindowOpenHandler((details) => {
    if (isSafeExternalUrl(details.url)) {
      void shell.openExternal(details.url)
    } else {
      logMain('warn', `blocked window-open to non-web URL: ${details.url.slice(0, 120)}`)
    }
    return { action: 'deny' }
  })

  win.webContents.on('will-navigate', (event, url) => {
    if (isAllowedAppNavigation(url, entryUrl)) return
    event.preventDefault()
    if (isSafeExternalUrl(url)) {
      void shell.openExternal(url)
    } else {
      logMain('warn', `blocked navigation to non-app URL: ${url.slice(0, 120)}`)
    }
  })
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1080,
    height: 720,
    minWidth: 960,
    minHeight: 640,
    show: false,
    autoHideMenuBar: true,
    title: 'DOVIRA',
    ...(process.platform === 'linux' ? { icon } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      // Plan §11: sandbox on. If the preload ever breaks under it, this is
      // the first thing to re-check (Phase 1 hardening item).
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  mainWindow.on('ready-to-show', () => {
    if (autoLaunched) {
      // IDM-style auto-start: stay hidden to the tray — no window
      // popup on every login. The tray icon (double-click / Show
      // DOVIRA) and the extension hooks (bringToFront) are the way
      // back in; they revive a hidden window with show().
      logMain('info', 'main window kept hidden (auto-launch)')
      return
    }
    mainWindow?.show()
  })

  // Phase 3: close-to-tray — when minimizeToTray is on and a tray icon
  // exists, closing the window hides it instead of quitting. The tray's
  // Quit menu and app.quit() set `quitting`, so a real quit is never
  // blocked by this guard. Without a tray (headless), close works as usual.
  mainWindow.on('close', (e) => {
    if (!quitting && settingsManager?.get().minimizeToTray && tray?.isCreated()) {
      e.preventDefault()
      mainWindow?.hide()
      logMain('info', 'window hidden to tray (close-to-tray)')
    }
  })

  // Preload errors are otherwise invisible (they only reach the DevTools
  // console). Log them — a throwing preload is the most likely cause of a
  // dead bridge, and this names the exact error.
  mainWindow.webContents.on('preload-error', (_event, preloadPath, error) => {
    logMain('error', `preload-error: ${preloadPath}: ${error.message}`)
  })

  // Renderer-mount ping: the 2026-11-22 Settings bug was a preload that
  // never exposed window.dovira, and nothing on disk recorded it. Ask the
  // loaded page directly and log the answer, so a dead bridge is provable
  // after the fact. executeJavaScript runs in the main world, where
  // contextBridge-exposed properties are visible.
  mainWindow.webContents.on('did-finish-load', () => {
    void (async () => {
      try {
        const t = await mainWindow?.webContents.executeJavaScript('typeof window.dovira')
        logMain('info', `renderer mounted: typeof window.dovira = ${String(t)}`)
        if (t !== 'object') {
          logMain(
            'error',
            'BRIDGE DEAD: preload did not expose window.dovira — the renderer shows the fatal bridge screen'
          )
        }
      } catch (err) {
        logMain('error', `renderer bridge ping failed: ${(err as Error).message}`)
      }
      try {
        // What the user actually sees: the fatal screen's text appears only
        // when the renderer's own gate found the bridge dead. The DOM is
        // shared across JS worlds, so this read stays valid even if the
        // typeof check above runs in a different world than the page.
        const fatalShown = await mainWindow?.webContents.executeJavaScript(
          "document.body.innerText.includes('অ্যাপের ভেতরের সংযোগ চালু হয়নি')"
        )
        logMain('info', `renderer mounted: fatal bridge screen shown = ${String(fatalShown)}`)
      } catch (err) {
        logMain('error', `renderer fatal-screen check failed: ${(err as Error).message}`)
      }
      // Home-state probes — React's init() IPC round-trip needs a moment,
      // and the 3s reading alone can't tell "slow init" from "stuck init".
      // Two readings do: slow ⟺ loading at 3s, settled at 12s. This proves
      // end-to-end that the bridge not only exists but answers: empty ⟺
      // init settled and the list is empty; failed ⟺ init settled with an
      // error; loading ⟺ init still hasn't settled.
      for (const delayMs of [3000, 12000]) {
        setTimeout(() => {
          void (async () => {
            try {
              const state = await mainWindow?.webContents.executeJavaScript(
                `(() => { const txt = document.body.innerText; ` +
                  `if (txt.includes('অ্যাপের ভেতরের সংযোগ চালু হয়নি') || txt.includes('internal connection did not start')) return 'fatal'; ` +
                  `if (txt.includes('এখনো কোনো ডাউনলোড নেই') || txt.includes('No downloads yet')) return 'empty'; ` +
                  `if (txt.includes('আবার চেষ্টা') || txt.includes('Retry')) return 'failed'; ` +
                  `if (txt.includes('লোড হচ্ছে') || txt.includes('Loading')) return 'loading'; ` +
                  `return 'list'; })()`
              )
              logMain(
                'info',
                `renderer mounted: home state after ${delayMs / 1000}s = ${String(state)}`
              )
              // Phase 3: speed graph — only present when a card is expanded
              // with samples, so "false" is expected on a fresh launch.
              const graph = await mainWindow?.webContents.executeJavaScript(
                "!!document.querySelector('.speed-graph')"
              )
              logMain('info', `renderer mounted: speed graph present = ${String(graph)}`)
            } catch (err) {
              logMain('error', `renderer home-state probe failed: ${(err as Error).message}`)
            }
          })()
        }, delayMs)
      }
    })()
  })

  guardWindowNavigation(mainWindow)

  // HMR for renderer base on electron-vite cli.
  // Load the remote URL for development or the local html file for production.
  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

/**
 * v1.4.1: IDM-style download progress window — one small window per
 * download, opened automatically when a download starts (any trigger:
 * Add dialog, extension, AI Assistant). Same renderer entry and
 * preload as the main window, with ?progress=<id> in the query — App
 * renders only the ProgressWindow component for that id. No
 * close-to-tray guard: closing it just closes it (the download keeps
 * running in the main window's list).
 */
function createProgressWindow(id: string): BrowserWindow {
  const win = new BrowserWindow({
    width: 480,
    height: 300,
    minWidth: 420,
    minHeight: 260,
    show: false,
    autoHideMenuBar: true,
    title: 'DOVIRA',
    ...(process.platform === 'linux' ? { icon } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  win.once('ready-to-show', () => win.show())

  win.webContents.on('preload-error', (_event, preloadPath, error) => {
    logMain('error', `preload-error (progress window ${id}): ${preloadPath}: ${error.message}`)
  })

  guardWindowNavigation(win)

  // Same entry as the main window — the ?progress= query switches the
  // renderer to the single-download ProgressWindow component.
  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    void win.loadURL(`${process.env['ELECTRON_RENDERER_URL']}?progress=${encodeURIComponent(id)}`)
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'), {
      query: { progress: id }
    })
  }
  return win
}

app.whenReady().then(() => {
  // Set app user model id for windows
  electronApp.setAppUserModelId('com.khalid635.dovira')

  // Security: enforce the renderer CSP as a response header too (defence
  // in depth — the meta tag in index.html is the primary enforcement).
  // Scoped to file:// (the packaged renderer); the Vite dev server keeps
  // its own headers so HMR is untouched.
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    if (details.url.startsWith('file://')) {
      callback({
        responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': [RENDERER_CSP] }
      })
    } else {
      callback({})
    }
  })

  // Default open or close DevTools by F12 in development
  // and ignore CommandOrControl + R in production.
  // see https://github.com/alex8088/electron-toolkit/tree/master/packages/utils
  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  const userData = app.getPath('userData')
  mkdirSync(userData, { recursive: true })
  initLogger(userData)
  logMain('info', `DOVIRA main starting — version ${app.getVersion()} — userData=${userData}`)

  try {
    db = new DoviraDb(join(userData, 'dovira.db'))
  } catch (err) {
    // Migration failure: never wipe user data. Tell the user, then quit.
    dialog.showErrorBox(
      'DOVIRA — Database error',
      `Could not open or migrate the download database.\n\n${(err as Error).message}`
    )
    app.quit()
    return
  }

  const settings = new SettingsManager(db)
  settingsManager = settings

  const appPath = app.getAppPath()
  const resourcesPath = process.resourcesPath
  const aria2Binary = findBinary('aria2', appPath, resourcesPath)
  const ytDlpBinary = findBinary('yt-dlp', appPath, resourcesPath)
  const ffmpegBinary = findBinary('ffmpeg', appPath, resourcesPath)
  const denoBinary = findBinary('deno', appPath, resourcesPath)
  // Phase 6: macOS/Linux binaries need the executable bit (a zip/tar
  // extraction does not always preserve it).
  for (const b of [aria2Binary, ytDlpBinary, ffmpegBinary, denoBinary]) {
    if (b) ensureExecutable(b)
  }
  const missing: string[] = []
  // Phase 6: aria2 is REQUIRED on Windows only. On macOS/Linux it is
  // built from source (scripts/build-aria2.sh) and may be absent — the
  // queue falls back to yt-dlp for plain files, so the app still runs.
  if (!aria2Binary && process.platform === 'win32') missing.push(ENGINE_FILES['aria2'])
  if (!aria2Binary && process.platform !== 'win32') {
    logMain(
      'warn',
      'aria2c not bundled on this platform — plain files will download through yt-dlp; torrents need aria2 (see README)'
    )
  }
  if (!ytDlpBinary) missing.push(ENGINE_FILES['yt-dlp'])
  if (!ffmpegBinary) missing.push(ENGINE_FILES['ffmpeg'])
  if (!denoBinary) missing.push(ENGINE_FILES['deno'])
  if (missing.length > 0) {
    logMain('error', `engine files missing: ${missing.join(', ')}`)
    dialog.showErrorBox(
      'DOVIRA — Engine missing',
      `These engine files were not found under resources/bin/${platformDirName()}:\n${missing.join('\n')}\nRun "npm run fetch-binaries" to download them.`
    )
    app.quit()
    return
  }
  const binDir = dirname((aria2Binary ?? ytDlpBinary) as string)
  // v0.6.1: the resolved paths are the first thing to check when an engine
  // call fails — v0.6.0 resolved them inside app.asar and every spawn
  // failed with ENOENT while the log showed nothing.
  logMain(
    'info',
    `engines resolved: yt-dlp=${ytDlpBinary} aria2=${aria2Binary ?? 'none'} ffmpeg=${ffmpegBinary} deno=${denoBinary} binDir=${binDir}`
  )

  // Security: verify the bundled engine binaries against known-good
  // SHA-256 hashes (plus hashes the app recorded after its own yt-dlp
  // updates). A mismatch warns loudly but never blocks startup — a
  // tampered binary is the user's problem to fix, not a reason to lose
  // their downloads. aria2 is optional on macOS/Linux (yt-dlp fallback),
  // so it is only checked when actually bundled.
  const engineBinaries: { name: string; path: string | null }[] = [
    { name: 'yt-dlp', path: ytDlpBinary },
    { name: 'ffmpeg', path: ffmpegBinary },
    { name: 'deno', path: denoBinary }
  ]
  if (aria2Binary) engineBinaries.unshift({ name: 'aria2', path: aria2Binary })
  void verifyEngineBinaries(
    engineBinaries,
    getExpectedBinaryHashes(),
    loadEngineHashOverrides(userData),
    currentPlatform()
  )
    .then(async (results) => {
      // Heal: a genuine official yt-dlp with no recorded override
      // (updated outside the app — dev run, manual replace, a build
      // that packaged a pre-updated binary) reads as a mismatch.
      // Verify it against yt-dlp's official SHA2-256SUMS; on a match
      // record the hash and treat it as ok. A tampered file can
      // never match the official sums, so the warning below still
      // fires for it (and when offline, adoption simply does not
      // happen and the warning stands).
      let healed = results
      const yt = results.find((r) => r.name === 'yt-dlp' && r.status === 'mismatch')
      if (yt && ytDlpBinary) {
        const adopted = await adoptOfficialYtDlp({
          ytDlpPath: ytDlpBinary,
          userData,
          recordHashOverride: recordEngineHashOverride
        })
        if (adopted) {
          healed = results.map((r) =>
            r === yt ? { ...r, status: 'ok' as const, expected: r.actual } : r
          )
          logMain('info', `binary check: yt-dlp adopted official ${adopted} (hash recorded)`)
        }
      }
      for (const r of healed) {
        if (r.status === 'ok') logMain('info', `binary check: ${r.name} ok`)
        else if (r.status === 'unknown')
          logMain('warn', `binary check: ${r.name} has no known-good hash — cannot verify`)
        else
          logMain(
            'error',
            `binary check: ${r.name} ${r.status} (expected ${r.expected ?? 'n/a'}, actual ${r.actual ?? 'n/a'})`
          )
      }
      const bad = healed.filter((r) => r.status === 'mismatch' || r.status === 'missing')
      if (bad.length > 0) {
        void dialog.showMessageBox({
          type: 'warning',
          title: 'DOVIRA — Engine binary warning',
          message: `These engine files look tampered with or unexpected:\n${bad.map((r) => `• ${r.name} (${r.status})`).join('\n')}\n\nDOVIRA will still run, but downloads may be unsafe. Reinstall DOVIRA or run "npm run fetch-binaries" to restore the official binaries.`
        })
      }
    })
    .catch((err) => {
      logMain('error', `binary check failed: ${(err as Error).message}`)
    })

  aria2 = aria2Binary ? new Aria2Manager(aria2Binary, settings.get().downloadDir) : null
  // Engine auto-update: one shared runner for the startup check and the
  // fetch self-heal. It records the outcome for Diagnostics and logs it
  // (info when current/updated, error on failure) — never swallowed.
  // Returns true only when yt-dlp was actually updated to a newer
  // release, so a self-heal retry is never wasted on the same binary.
  const runEngineAutoUpdate = async (): Promise<boolean> => {
    const outcome = await updateYtDlpIfOutdated({
      binDir,
      ytDlpPath: ytDlpBinary as string,
      userData,
      recordHashOverride: recordEngineHashOverride,
      knownGoodHash:
        loadEngineHashOverrides(userData)['yt-dlp'] ??
        getExpectedBinaryHashes()[currentPlatform()]?.['yt-dlp'] ??
        null
    })
    lastEngineAutoUpdate = {
      checked: outcome.checked,
      updated: outcome.updated,
      version: outcome.version,
      error: outcome.error,
      at: Date.now()
    }
    if (!outcome.checked) {
      logMain('warn', `yt-dlp auto-update skipped: ${outcome.error ?? 'unknown reason'}`)
    } else if (outcome.updated) {
      logMain('info', `yt-dlp auto-update: updated to ${outcome.version}`)
    } else if (outcome.error) {
      logMain(
        'error',
        `yt-dlp auto-update FAILED: ${outcome.error} (kept ${outcome.version ?? 'unknown'})`
      )
    } else {
      logMain('info', `yt-dlp auto-update: already current (${outcome.version})`)
    }
    return outcome.updated
  }
  // Engine self-heal: a fetch that fails with a stale-engine signature
  // updates yt-dlp once and retries. Only when the auto-update setting
  // is on — an explicit OFF means the user wants manual control.
  const healYtDlp = async (): Promise<boolean> => {
    if (!settings.get().engineAutoUpdate) return false
    return runEngineAutoUpdate()
  }

  // v1.6: yt-dlp browser impersonation. Support is probed once
  // (cached in the manager); the Settings toggle decides whether the
  // picked target rides along on yt-dlp calls. Unsupported builds
  // simply never get the flag — the Settings status line says so.
  let impersonateTargets: string[] | null = null
  const getImpersonateStatus = async (): Promise<{
    supported: boolean
    targets: string[]
    active: string | null
  }> => {
    if (impersonateTargets === null) {
      impersonateTargets = ytDlpBinary ? await ytdlp.detectImpersonateTargets() : []
    }
    const active = settings.get().ytdlpImpersonate
      ? pickImpersonateTarget(impersonateTargets)
      : null
    return { supported: impersonateTargets.length > 0, targets: impersonateTargets, active }
  }
  // Phase 3: yt-dlp reads cookies + proxy live from Settings on every call.
  const ytdlp = new YtDlpManager(
    ytDlpBinary as string,
    binDir,
    denoBinary,
    () => {
      const s = settings.get()
      return {
        cookieBrowser: s.cookieBrowser,
        cookiesFile: s.cookiesFile,
        proxyUrl: s.proxyUrl,
        // Phase 4: the download archive lives in userData; only when the
        // skip-downloaded setting is on.
        downloadArchive: s.playlistSkipDownloaded ? join(userData, 'download-archive.txt') : null,
        // v1.6: impersonation target when enabled + supported.
        impersonate:
          s.ytdlpImpersonate && impersonateTargets
            ? pickImpersonateTarget(impersonateTargets)
            : null
      }
    },
    healYtDlp,
    join(userData, 'ext-cookies')
  )
  // Probe impersonation support in the background so the first
  // yt-dlp call already knows (a slow probe never blocks startup).
  void getImpersonateStatus().then((st) =>
    logMain(
      'info',
      `yt-dlp impersonation: supported=${st.supported} targets=${st.targets.length} active=${st.active ?? 'off'}`
    )
  )
  queue = new QueueManager(db, settings, aria2, ytdlp)
  // v1.8: the queue reads the Gemini key through safeStorage.
  queue.setTokenCrypto(makeTokenCrypto())
  // v1.9: LAN hostel cache — inert until Settings turns sharing on.
  lanManager = new LanManager({
    db,
    settings,
    tokenCrypto: makeTokenCrypto(),
    queue,
    version: app.getVersion(),
    onStatusChanged: () => {
      for (const w of BrowserWindow.getAllWindows()) {
        w.webContents.send('dovira:lan:status')
      }
    },
    onPairRequest: (req) => {
      for (const w of BrowserWindow.getAllWindows()) {
        w.webContents.send('dovira:lan:pair-request', req)
      }
    },
    toast: (t) => {
      for (const w of BrowserWindow.getAllWindows()) {
        w.webContents.send('dovira:toast', t)
      }
    }
  })
  queue.setLanManager(lanManager)
  // v2.0: Study pack — inert until Settings turns Study mode on.
  studyManager = new StudyManager({
    db,
    settings,
    queue,
    ytdlp,
    tokenCrypto: makeTokenCrypto(),
    toast: (t) => {
      for (const w of BrowserWindow.getAllWindows()) {
        w.webContents.send('dovira:toast', t)
      }
    },
    onCoursesChanged: () => {
      for (const w of BrowserWindow.getAllWindows()) {
        w.webContents.send('dovira:study:courses')
      }
    }
  })
  queue.setStudyManager(studyManager)
  rpcUserData = userData
  // Fix 2(a): resume rows left 'queued' by a previous session. The
  // constructor deliberately never pumps (tests construct a second
  // manager over seeded rows), so this one explicit call does it.
  void queue.resumeQueued()

  // v1.4.1: IDM-style progress window — open a small window the moment
  // any download starts (Add dialog, extension, Assistant). The
  // manager is idempotent: a download already showing a window just
  // gets focused. Home-list progress is untouched (ipc.ts forwards the
  // same queue events to every window).
  queue.on('status', (s: StatusEvent) => progressWindows.onStatus(s.id, s.status))

  // Next-level: channel subscriptions — local polling, no server.
  // The manager is passed to registerIpc; the polling loop below it
  // (60s after startup, then every 6h) emits an event when new videos
  // are found so the renderer refreshes the list + toasts.
  const subscriptions = new SubscriptionManager({
    db,
    fetchPlaylist: (url: string) => ytdlp.fetchPlaylist(url)
  })

  // Phase 3: scheduler — countdown events go to every window.
  scheduler = new SchedulerManager(queue, settings, {
    onCountdown: (c) => {
      for (const w of BrowserWindow.getAllWindows()) {
        w.webContents.send('dovira:scheduler:countdown', c)
      }
    },
    onLog: (line) => logMain('info', line)
  })
  scheduler.start()

  // Phase 3: tray — Quit sets `quitting` so close-to-tray never blocks it.
  tray = new TrayManager(
    () => mainWindow,
    queue,
    (line) => logMain('info', line),
    () => {
      quitting = true
      app.quit()
    }
  )
  tray.create(icon)

  // Phase 3: clipboard watch — only started when the setting is on.
  clipboardWatcher = new ClipboardWatcher(
    queue,
    (url) => {
      // Logged so a headless run can prove the watcher fired (the toast
      // itself is renderer-side and invisible from SSH).
      logMain('info', `clipboard: link detected — ${url}`)
      for (const w of BrowserWindow.getAllWindows()) {
        w.webContents.send('dovira:clipboard:link', url)
      }
    },
    (line) => logMain('info', line)
  )
  if (settings.get().clipboardWatch) clipboardWatcher.start()

  // Phase 5: Local API for the browser extension — 127.0.0.1 only,
  // Bearer token required on every request. Start is best-effort: a
  // bind failure is logged and the app runs on without it.
  // Dialog-first handoff: a popup / right-click / intercept /
  // floating-button send opens the Add dialog at once (the window is
  // shown/focused) instead of waiting ~10 s for yt-dlp extraction —
  // the dialog runs fetchInfo in the background. The floating button
  // used to send direct instead (2026-11-24: it opens the dialog now,
  // so the user picks quality/audio); the direct path stays for API
  // senders and the AI Assistant, and onDirectDownloadStarted below
  // brings the window forward when one starts.
  localApi = new LocalApiServer(
    settings,
    queue,
    userData,
    {
      onExtensionDownload: (req: ExtensionDownloadRequest) => {
        // v1.4.1: address the MAIN window explicitly. getAllWindows()[0]
        // used to be the main window, but once a download progress window
        // exists it can be [0] instead — the dialog would then open in a
        // store that never renders it, and the main window shows nothing
        // (found live 2026-11-24: dialog opens with no progress window,
        // never with one). mainWindow is set by createWindow() below
        // before any POST can arrive, and the closure reads it live.
        const win = mainWindow
        if (win) {
          // 2026-11-24: show() + focus() alone did NOT bring the window
          // forward over Brave — Windows blocks a background app from
          // stealing focus, and show() on a visible window does not
          // reorder it. bringToFront pulses always-on-top so the dialog
          // is actually seen; it also revives a minimized or
          // tray-hidden window.
          logMain('info', 'local-api: bringing main window forward for extension dialog')
          bringToFront(win)
          win.webContents.send('dovira:extension:download', req)
        }
      },
      onDirectDownloadStarted: () => {
        // The queue's status/progress events already refresh the list —
        // just bring the window forward over the download in progress.
        // Same explicit-main-window rule as onExtensionDownload above,
        // and the same bringToFront treatment: plain show() + focus()
        // cannot steal the foreground from the browser on Windows.
        const win = mainWindow
        if (win) {
          logMain('info', 'local-api: bringing main window forward for direct download')
          bringToFront(win)
        }
      }
    },
    getSetupGuideVideoPath(app.getAppPath(), process.resourcesPath)
  )
  void localApi.start()

  applyRuntimeSettings(settings.get())

  // Phase 6: app auto-update — state events go to every window.
  const appUpdater = new AppUpdater(
    () => settings.get(),
    (s) => {
      for (const w of BrowserWindow.getAllWindows()) {
        w.webContents.send('dovira:update:state', s)
      }
    }
  )
  updater = appUpdater

  registerIpc({
    queue,
    settings,
    db,
    aria2,
    aria2Binary,
    ytDlpBinary,
    ffmpegBinary,
    denoBinary,
    binDir,
    engineBinaries,
    userData,
    getMainWindow: () => mainWindow,
    scheduler,
    localApi,
    updater,
    subscriptions,
    onSettingsChanged: (s) => applyRuntimeSettings(s),
    getLastEngineAutoUpdate: () => lastEngineAutoUpdate,
    getImpersonateStatus,
    // v1.9: LAN hostel cache manager (Settings > LAN sharing).
    lanManager,
    // v2.0: Study-pack manager (Settings > Study + Study page).
    studyManager,
    // v1.8: RPC status + token regeneration for Settings > Automation.
    getRpcStatus: () => rpcStatus(),
    regenerateRpcToken: () => {
      const token = regenerateRpcToken(settings, makeTokenCrypto())
      rpcServer?.setToken(token)
      void syncRpcServer(settings.get())
      return rpcStatus()
    }
  })

  // Next-level: subscription polling — first check 60s after startup,
  // then every 6 hours. New videos → the renderer refreshes + toasts.
  const emitSubsUpdated = (): void => {
    for (const w of BrowserWindow.getAllWindows()) {
      w.webContents.send('dovira:subscriptions:updated')
    }
  }
  setTimeout(() => {
    void subscriptions.checkAll().then((r) => {
      if (r.found > 0) emitSubsUpdated()
    })
  }, 60_000)
  setInterval(
    () => {
      void subscriptions.checkAll().then((r) => {
        if (r.found > 0) emitSubsUpdated()
      })
    },
    6 * 60 * 60 * 1000
  )

  logMain('info', 'window created')
  // Phase 7: pre-warm yt-dlp — the first fetchInfo after a cold start pays
  // the exe spawn cost (the user reported a 10s first fetch). Fire and
  // forget: never blocks window creation, failures are silent.
  void getYtDlpVersion(ytDlpBinary as string)
    .then((v) => logMain('info', `yt-dlp pre-warmed: ${v ?? 'unknown version'}`))
    .catch(() => {
      // Silent — the first real fetch still works, just slower.
    })
  createWindow()
  // Phase 6: one delayed startup check (only when the setting is on).
  appUpdater.startStartupCheck(10_000)
  // Engine auto-update: when the setting is on, check the latest yt-dlp
  // shortly after startup and update it in place. Silent when already
  // current; every other outcome is logged and shown in Diagnostics.
  // Delayed so it never contends with window creation or the first
  // fetch — and if a download is already running, the in-use binary
  // simply fails the replace and the next startup retries.
  setTimeout(() => {
    if (settings.get().engineAutoUpdate) void runEngineAutoUpdate()
  }, 30_000)

  app.on('activate', function () {
    // On macOS it's common to re-create a window in the app when the
    // dock icon is clicked and there are no other windows open.
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

// Quit when all windows are closed, except on macOS. There, it's common
// for applications and their menu bar to stay active until the user quits
// explicitly with Cmd + Q.
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

// Synchronous cleanup: stop the engine, flush the DB, then exit.
app.on('before-quit', () => {
  quitting = true
  try {
    scheduler?.stop()
  } catch {
    // Never block quitting on cleanup.
  }
  try {
    clipboardWatcher?.stop()
  } catch {
    // Never block quitting on cleanup.
  }
  try {
    tray?.destroy()
  } catch {
    // Never block quitting on cleanup.
  }
  try {
    localApi?.stop()
  } catch {
    // Never block quitting on cleanup.
  }
  try {
    void rpcServer?.stop()
  } catch {
    // Never block quitting on cleanup.
  }
  try {
    void lanManager?.shutdown()
  } catch {
    // Never block quitting on cleanup.
  }
  try {
    queue?.shutdown()
  } catch {
    // Never block quitting on cleanup.
  }
  try {
    void aria2?.stop()
  } catch {
    // Ignore.
  }
  try {
    db?.close()
  } catch {
    // Ignore.
  }
})
