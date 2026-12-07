import { create } from 'zustand'
import type {
  AddOptions,
  AppInfo,
  AppUpdateState,
  BudgetStatus,
  LanPairRequest,
  LanStatus,
  DownloadCategory,
  DownloadInfo,
  FileChecksumResult,
  EngineInfo,
  NetworkClass,
  PlainFileInfo,
  PlaylistInfo,
  ProgressEvent,
  PublisherVerifyResult,
  RelinkResult,
  SchedulerCountdown,
  Settings,
  StatusEvent,
  Subscription,
  SubscriptionVideo,
  ToastEvent,
  TorrentPriority,
  VideoInfo
} from '../../main/types.ts'
import { t, type Language } from './i18n'
import { buildMediaOptions, defaultHeightFor, looksLikeUrl } from './util/quickAdd.ts'
import {
  EMPTY_SELECTION,
  pruneSelection,
  selectAll,
  toggleSelect as toggleSelectPure,
  type SelectionState
} from './util/selection.ts'
import type { CategoryFilter } from './util/categories.ts'
import type { SortMode } from './util/listView.ts'

export type { SortMode }

export type Filter = 'all' | 'downloading' | 'queued' | 'completed' | 'video' | 'audio' | 'files'
export type View = 'home' | 'history' | 'settings' | 'assistant' | 'subscriptions' | 'study'

export interface Toast {
  key: string
  params?: Record<string, string | number>
  at: number
  /** Phase 3: optional action button (clipboard-link toast opens the dialog). */
  action?: { labelKey: string; url: string }
}

interface Store {
  downloads: DownloadInfo[]
  filter: Filter
  view: View
  settings: Settings | null
  appInfo: AppInfo | null
  language: Language
  loaded: boolean
  /** Set when one of the startup loads failed — the app keeps working. */
  initError: string | null
  toast: Toast | null
  init: () => Promise<void>
  refresh: () => Promise<void>
  addDownload: (
    url: string,
    saveDir?: string,
    opts?: { skipDuplicateCheck?: boolean }
  ) => Promise<{ ok: boolean; error?: string }>
  pause: (id: string) => Promise<void>
  resume: (id: string) => Promise<void>
  cancel: (id: string) => Promise<void>
  remove: (id: string, deleteFile: boolean) => Promise<void>
  retry: (id: string) => Promise<void>
  // Next-level: pin to the top of the queue (persisted).
  togglePin: (id: string) => Promise<void>
  // Next-level: stop a live-stream recording and KEEP the .ts file.
  stopRecording: (id: string) => Promise<void>
  // Next-level: preview URL for a completed video/audio row.
  previewUrl: (id: string) => Promise<string | null>
  // v1.3.1: setup-guide video URL.
  setupGuideUrl: () => Promise<string | null>
  setFilter: (f: Filter) => void
  setView: (v: View) => void
  updateSettings: (patch: Partial<Settings>) => Promise<void>
  showToast: (
    key: string,
    params?: Record<string, string | number>,
    action?: { labelKey: string; url: string }
  ) => void
  // Phase 3: speed graph — last 60 speed samples per download, oldest first.
  speedHistory: Record<string, number[]>
  // Issue #7: current Smart Download network class (fast / medium / slow /
  // unstable), from the latest progress/status event. Null before any event.
  networkClass: NetworkClass | null
  // Phase 3: scheduler countdown modal (null = no countdown running).
  schedulerCountdown: SchedulerCountdown | null
  cancelSchedulerCountdown: () => Promise<void>
  // Phase 3: History + queue reorder.
  historyMissing: () => Promise<string[]>
  redownload: (id: string) => Promise<{ ok: boolean; error?: string }>
  clearHistory: () => Promise<number>
  moveToTop: (id: string) => Promise<void>
  reorderDownloads: (id: string, beforeId: string | null) => Promise<void>
  // Add Download dialog (Phase 2).
  dialogOpen: boolean
  dialogUrl: string
  dialogLoading: boolean
  dialogInfo: VideoInfo | null
  dialogPlainFile: PlainFileInfo | null
  /** Phase 4: a playlist/channel fetch result (dialog shows the entry list). */
  dialogPlaylist: PlaylistInfo | null
  /** Phase 4: a magnet/.torrent fetch result (dialog shows name + note). */
  dialogTorrent: { name: string; totalBytes?: number; fileCount?: number } | null
  dialogError: string | null
  /** Raw IPC error text — shown in the dialog in dev only, never the user-facing message. */
  dialogErrorDetail: string | null
  /** v1.6: the pasted URL was a wrapper/shortener — the dialog shows the real target. */
  dialogUnwrappedFrom: string | null
  openDialog: (url?: string) => void
  closeDialog: () => void
  /** Dialog-first extension flow: the URL the floating button just sent (null otherwise). */
  extensionRequest: { url: string } | null
  /** Open the Add dialog for an extension send (records it so cancel can discard its temp cookies file). */
  openExtensionDownload: (req: { url: string }) => void
  // One-click paste-and-download (Cobalt-inspired).
  quickPasteBusy: boolean
  quickPasteDownload: () => void
  // Phase 7: site grabber dialog (opened from the Sidebar).
  grabberOpen: boolean
  openGrabber: () => void
  closeGrabber: () => void
  // Phase 7: per-download speed limit (KB/s, 0 = use the global limit).
  setDownloadSpeedLimit: (id: string, kbps: number) => Promise<boolean>
  // v1.6 (Resilience): connection tuner, name-conflict resolution, relink.
  setDownloadConnections: (id: string, n: number) => Promise<boolean>
  resolveNameConflict: (
    id: string,
    choice: 'overwrite' | 'rename' | 'skip',
    applyToAll: boolean
  ) => Promise<{ ok: boolean; resolved: number; error?: string }>
  relinkDownload: (id: string, url: string, force?: boolean) => Promise<RelinkResult>
  // v1.7: torrent file selection.
  confirmTorrentSelection: (
    id: string,
    selected: number[],
    priorities: Record<string, TorrentPriority>
  ) => Promise<{ ok: boolean; error?: string }>
  cancelTorrentSelection: (id: string) => Promise<boolean>
  reopenTorrentSelection: (id: string) => Promise<boolean>
  fetchInfo: (url: string, force?: boolean) => Promise<void>
  addWithOptions: (opts: AddOptions) => Promise<{
    ok: boolean
    error?: string
    errorDetail?: string
  }>
  // Phase 4: playlist / thumbnail-only / batch / archive.
  addPlaylist: (items: AddOptions[]) => Promise<{ added: number; failed: number }>
  addThumbnailOnly: (
    url: string,
    saveDir?: string
  ) => Promise<{ ok: boolean; id?: string; error?: string }>
  importBatchFile: () => Promise<string[] | null>
  clearDownloadArchive: () => Promise<boolean>
  // Engines (Phase 2).
  engines: EngineInfo[]
  enginesLoading: boolean
  loadEngines: (checkForUpdates: boolean) => Promise<void>
  updateEngine: (name: string) => Promise<{ ok: boolean; error?: string }>
  // App auto-update (Phase 6).
  appUpdate: AppUpdateState
  checkAppUpdate: () => Promise<void>
  downloadAppUpdate: () => Promise<void>
  installAppUpdate: () => Promise<void>
  // v1.2.0: first-run setup wizard (also re-openable from Settings).
  wizardOpen: boolean
  openWizard: () => void
  closeWizard: () => void
  // Next-level: channel subscriptions (local polling).
  subscriptions: Subscription[]
  subscriptionsLoading: boolean
  loadSubscriptions: () => Promise<void>
  addSubscription: (url: string) => Promise<{ ok: boolean; error?: string }>
  removeSubscription: (id: string) => Promise<void>
  checkSubscriptions: () => Promise<void>
  checkSubscription: (id: string) => Promise<void>
  downloadSubscriptionVideo: (subId: string, video: SubscriptionVideo) => Promise<void>
  // v1.5 look upgrade: toolbar filter/sort, multi-selection, detail drawer.
  categoryFilter: CategoryFilter
  sortMode: SortMode
  selection: SelectionState
  detailId: string | null
  setCategoryFilter: (c: CategoryFilter) => void
  setSortMode: (m: SortMode) => void
  toggleSelect: (id: string, orderedIds: string[], shiftKey: boolean) => void
  selectAllVisible: (visibleIds: string[]) => void
  clearSelection: () => void
  openDetail: (id: string) => void
  closeDetail: () => void
  batchPause: () => Promise<void>
  batchResume: () => Promise<void>
  batchRetry: () => Promise<void>
  batchRemove: (deleteFile: boolean) => Promise<void>
  moveSelectedToCategory: (category: DownloadCategory, moveFile: boolean) => Promise<void>
  verifyChecksum: (id: string, expected?: string | null) => Promise<FileChecksumResult>
  // v1.8 (Signature core): data budget + publisher verify + suggestions.
  budget: BudgetStatus | null
  refreshBudget: () => Promise<void>
  verifyPublisher: (id: string) => Promise<PublisherVerifyResult>
  applyCleanRename: (id: string) => Promise<{ ok: boolean; name?: string; error?: string }>
  undoCleanRename: (id: string) => Promise<{ ok: boolean; error?: string }>
  dismissRename: (id: string) => Promise<void>
  acceptCategory: (id: string) => Promise<void>
  dismissCategory: (id: string) => Promise<void>
  // v1.9 (LAN hostel cache): sharing status + pairing prompt.
  lan: LanStatus | null
  lanPairRequest: LanPairRequest | null
  refreshLan: () => Promise<void>
  acceptLanPair: () => Promise<void>
  rejectLanPair: () => Promise<void>
}

// Event listeners + the 5s refresh interval are attached once per renderer
// lifetime. init() can run again via the Settings Retry button — attaching
// twice would double-fire every progress/status update.
let listenersAttached = false

export const useStore = create<Store>()((set, get) => ({
  downloads: [],
  filter: 'all',
  categoryFilter: 'all',
  sortMode: 'queue',
  selection: EMPTY_SELECTION,
  detailId: null,
  view: 'home',
  settings: null,
  appInfo: null,
  language: 'bn',
  loaded: false,
  initError: null,
  toast: null,
  dialogOpen: false,
  grabberOpen: false,
  wizardOpen: false,
  dialogUrl: '',
  dialogLoading: false,
  dialogInfo: null,
  dialogPlainFile: null,
  dialogPlaylist: null,
  dialogTorrent: null,
  dialogError: null,
  dialogErrorDetail: null,
  dialogUnwrappedFrom: null,
  extensionRequest: null,
  quickPasteBusy: false,
  engines: [],
  enginesLoading: false,
  subscriptions: [],
  subscriptionsLoading: false,
  appUpdate: { state: 'idle', version: null, progress: null, error: null },
  speedHistory: {},
  networkClass: null,
  schedulerCountdown: null,
  budget: null,
  lan: null,
  lanPairRequest: null,

  init: async () => {
    // Dead bridge (the preload never exposed window.dovira): no IPC call
    // can work. Settle as a failed init with a distinct code instead of
    // hanging forever — evaluating `window.dovira.getSettings()` throws
    // before Promise.allSettled even runs when window.dovira itself is
    // undefined, which is exactly how the 2026-11-22 Settings "…" bug
    // happened: init() rejected, loaded stayed false, initError stayed
    // null, and the Settings page showed a bare "…" with no error.
    if (typeof window.dovira === 'undefined') {
      set({ loaded: true, initError: 'bridge' })
      get().showToast('toast.initFailed')
      return
    }

    // Hard timeout: init must ALWAYS settle. A hanging IPC call (or a
    // preload that died mid-flight) used to leave loaded=false forever.
    const INIT_TIMEOUT_MS = 15_000
    let timedOut = false
    const cancelled = { current: false }
    const load = async (): Promise<void> => {
      const [settingsRes, downloadsRes, appInfoRes, appUpdateRes, subsRes] =
        await Promise.allSettled([
          window.dovira.getSettings(),
          window.dovira.listDownloads(),
          window.dovira.getAppInfo(),
          window.dovira.getAppUpdateState(),
          window.dovira.listSubscriptions()
        ])
      // A timed-out attempt must not overwrite the timeout error later.
      if (cancelled.current) return
      const settings = settingsRes.status === 'fulfilled' ? settingsRes.value : null
      const downloads = downloadsRes.status === 'fulfilled' ? downloadsRes.value : []
      const appInfo = appInfoRes.status === 'fulfilled' ? appInfoRes.value : null
      const appUpdate: AppUpdateState =
        appUpdateRes.status === 'fulfilled'
          ? appUpdateRes.value
          : { state: 'idle', version: null, progress: null, error: null }
      const subscriptions = subsRes.status === 'fulfilled' ? subsRes.value : []
      const failed =
        settingsRes.status === 'rejected' ||
        downloadsRes.status === 'rejected' ||
        appInfoRes.status === 'rejected'
      set({
        settings,
        downloads,
        appInfo,
        appUpdate,
        subscriptions,
        language: settings?.language ?? 'bn',
        loaded: true,
        initError: failed ? 'init' : null
      })
      if (failed) get().showToast('toast.initFailed')
      void get().refreshBudget()
    }
    // The timer is cleared in `finally`: without that, a won race would
    // still reject the losing timeout promise 15s later (unhandled).
    let timeoutId: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<never>((_resolve, reject) => {
      timeoutId = setTimeout(() => {
        timedOut = true
        reject(new Error('init-timeout'))
      }, INIT_TIMEOUT_MS)
    })
    try {
      await Promise.race([load(), timeout])
    } catch {
      // Either the timeout fired or load() itself threw (e.g. the bridge
      // died between the check above and the first IPC call). Either way
      // init settles with a distinct code — never a bare "…".
      cancelled.current = true
      set({ loaded: true, initError: timedOut ? 'initTimeout' : 'init' })
      get().showToast('toast.initFailed')
      return
    } finally {
      if (timeoutId !== undefined) clearTimeout(timeoutId)
    }

    if (listenersAttached) return
    listenersAttached = true
    // Dialog-first extension flow: a floating-button click opens the
    // Add dialog the moment the extension POSTs — no fetchInfo wait.
    // Guarded: an old preload (stale build) must not break init.
    if (typeof window.dovira.onExtensionDownload === 'function') {
      window.dovira.onExtensionDownload((req) => {
        get().openExtensionDownload(req)
      })
      // Startup race: a send that arrived before the renderer mounted
      // is pulled once here instead of being lost.
      void window.dovira
        .getPendingExtensionDownload()
        .then((req) => {
          if (req) get().openExtensionDownload(req)
        })
        .catch(() => {
          // No pending request (or an old preload) — nothing to open.
        })
    }
    window.dovira.onProgress((p: ProgressEvent) => {
      set((s) => {
        const downloads = s.downloads.map((d) =>
          d.id === p.id
            ? {
                ...d,
                doneBytes: p.doneBytes,
                totalBytes: p.totalBytes,
                speedBps: p.speedBps,
                etaSeconds: p.etaSeconds,
                status: p.status,
                // v1.5: aria2 piece map + engine detail for the chunk-map line.
                pieceBitfield: p.pieceBitfield ?? d.pieceBitfield,
                numPieces: p.numPieces ?? d.numPieces,
                pieceLength: p.pieceLength ?? d.pieceLength,
                connections: p.connections ?? d.connections,
                seeders: p.seeders ?? d.seeders,
                // v1.7: swarm detail + torrent selection ride progress.
                peers: p.peers ?? d.peers,
                leechers: p.leechers ?? d.leechers,
                uploadBytes: p.uploadBytes ?? d.uploadBytes,
                uploadSpeedBps: p.uploadSpeedBps ?? d.uploadSpeedBps,
                ratio: p.ratio ?? d.ratio,
                dhtEnabled: p.dhtEnabled !== undefined ? p.dhtEnabled : d.dhtEnabled,
                topPeerDownBps: p.topPeerDownBps ?? d.topPeerDownBps,
                topPeerUpBps: p.topPeerUpBps ?? d.topPeerUpBps,
                torrentSelectionPending: p.torrentSelectionPending ?? d.torrentSelectionPending,
                torrentFiles: p.torrentFiles ?? d.torrentFiles,
                torrentSelected: p.torrentSelected ?? d.torrentSelected,
                torrentPriorities: p.torrentPriorities ?? d.torrentPriorities,
                torrentSelectionExpanded: p.torrentSelectionExpanded ?? d.torrentSelectionExpanded
              }
            : d
        )
        // Phase 3: feed the speed graph — keep the last 60 samples.
        let speedHistory = s.speedHistory
        if (p.status === 'downloading') {
          const next = [...(s.speedHistory[p.id] ?? []), p.speedBps]
          if (next.length > 60) next.splice(0, next.length - 60)
          speedHistory = { ...s.speedHistory, [p.id]: next }
        } else if (p.status === 'completed' || p.status === 'failed' || p.status === 'cancelled') {
          if (p.id in s.speedHistory) {
            speedHistory = { ...s.speedHistory }
            delete speedHistory[p.id]
          }
        }
        return { downloads, speedHistory, networkClass: p.networkClass ?? s.networkClass }
      })
    })
    window.dovira.onStatus((ev: StatusEvent) => {
      // v1.8: rows added outside this renderer (RPC/CLI, extension,
      // torrent file) arrive as events for unknown ids — refresh so
      // they (and their dialogs) appear live instead of on the next
      // completion.
      if (!get().downloads.some((d) => d.id === ev.id)) void get().refresh()
      set((s) => ({
        downloads: s.downloads.map((d) =>
          d.id === ev.id
            ? {
                ...d,
                status: ev.status,
                errorCode: ev.errorCode ?? d.errorCode,
                errorMessage: ev.errorMessage ?? d.errorMessage,
                // v1.6: conflict state rides the status event so the
                // dialog opens the moment a row parks.
                nameConflict: ev.nameConflict ?? d.nameConflict,
                conflictExistingSize:
                  ev.conflictExistingSize !== undefined
                    ? ev.conflictExistingSize
                    : d.conflictExistingSize,
                conflictExistingAt:
                  ev.conflictExistingAt !== undefined
                    ? ev.conflictExistingAt
                    : d.conflictExistingAt,
                conflictOwnedLive: ev.conflictOwnedLive ?? d.conflictOwnedLive,
                // v1.7: selection state rides the status event so the
                // dialog opens the moment metadata lands.
                torrentSelectionPending: ev.torrentSelectionPending ?? d.torrentSelectionPending,
                torrentFiles: ev.torrentFiles ?? d.torrentFiles,
                torrentSelected: ev.torrentSelected ?? d.torrentSelected,
                torrentPriorities: ev.torrentPriorities ?? d.torrentPriorities,
                torrentSelectionExpanded: ev.torrentSelectionExpanded ?? d.torrentSelectionExpanded
              }
            : d
        ),
        networkClass: ev.networkClass ?? s.networkClass
      }))
      if (ev.status === 'completed' || ev.status === 'failed' || ev.status === 'cancelled') {
        // Phase 3: drop the finished download's speed history.
        set((s) => {
          if (!(ev.id in s.speedHistory)) return s
          const speedHistory = { ...s.speedHistory }
          delete speedHistory[ev.id]
          return { speedHistory }
        })
        void get().refresh()
      }
    })
    window.dovira.onToast((toastEv: ToastEvent) => {
      get().showToast(toastEv.key, toastEv.params)
    })
    // v1.9: LAN status changes + pairing prompts.
    window.dovira.onLanStatus(() => {
      void get().refreshLan()
    })
    window.dovira.onLanPairRequest((req) => {
      set({ lanPairRequest: req })
      void get().refreshLan()
    })
    // Phase 3: scheduler countdown modal + clipboard-link toast.
    window.dovira.onSchedulerCountdown((c) => {
      set({ schedulerCountdown: c })
    })
    window.dovira.onClipboardLink((url) => {
      get().showToast('toast.clipboardLink', undefined, {
        labelKey: 'toast.clipboardAdd',
        url
      })
    })
    // Phase 6: app auto-update state (check / download / verify / ready).
    window.dovira.onAppUpdateState((s: AppUpdateState) => {
      set({ appUpdate: s })
    })
    // Next-level: a background subscription check found new videos —
    // refresh the list and tell the user.
    window.dovira.onSubscriptionsUpdated(() => {
      void get().loadSubscriptions()
      get().showToast('subs.checked')
    })

    // Status bar numbers (disk free) refresh every 5s.
    setInterval(() => {
      void window.dovira
        .getAppInfo()
        .then((ai) => set({ appInfo: ai }))
        .catch(() => {
          // Keep the last known info — a failed refresh must not blank it.
        })
      // v1.8: the budget meter rides the same 5s tick.
      void get().refreshBudget()
      // v1.9: LAN peer online states ride it too.
      void get().refreshLan()
    }, 5000)
  },

  refresh: async () => {
    try {
      const downloads = await window.dovira.listDownloads()
      set((s) => ({
        downloads,
        selection: pruneSelection(
          s.selection,
          downloads.map((d) => d.id)
        ),
        detailId: s.detailId && downloads.some((d) => d.id === s.detailId) ? s.detailId : null
      }))
    } catch {
      // Keep the current list on a transient failure.
    }
  },

  addDownload: async (url, saveDir, opts) => {
    const res = await window.dovira.addDownload(url, saveDir, opts)
    if (res.ok) {
      await get().refresh()
      get().showToast('toast.added')
    }
    return res
  },

  pause: async (id: string) => {
    await window.dovira.pauseDownload(id)
  },
  resume: async (id: string) => {
    await window.dovira.resumeDownload(id)
  },
  cancel: async (id: string) => {
    await window.dovira.cancelDownload(id)
  },
  remove: async (id, deleteFile) => {
    await window.dovira.removeDownload(id, deleteFile)
    await get().refresh()
  },
  retry: async (id: string) => {
    await window.dovira.retryDownload(id)
  },
  // --- v1.5 look upgrade actions ---
  setCategoryFilter: (c) => set({ categoryFilter: c }),
  setSortMode: (m) => set({ sortMode: m }),
  toggleSelect: (id, orderedIds, shiftKey) =>
    set((s) => ({ selection: toggleSelectPure(s.selection, id, orderedIds, shiftKey) })),
  selectAllVisible: (visibleIds) => set((s) => ({ selection: selectAll(s.selection, visibleIds) })),
  clearSelection: () => set({ selection: EMPTY_SELECTION }),
  openDetail: (id) => set({ detailId: id }),
  closeDetail: () => set({ detailId: null }),
  batchPause: async () => {
    const { downloads, selection } = get()
    const ids = downloads
      .filter((d) => selection.selected.includes(d.id) && d.status === 'downloading')
      .map((d) => d.id)
    await Promise.all(ids.map((id) => window.dovira.pauseDownload(id)))
    await get().refresh()
  },
  batchResume: async () => {
    const { downloads, selection } = get()
    const ids = downloads
      .filter((d) => selection.selected.includes(d.id) && d.status === 'paused')
      .map((d) => d.id)
    await Promise.all(ids.map((id) => window.dovira.resumeDownload(id)))
    await get().refresh()
  },
  batchRetry: async () => {
    const { downloads, selection } = get()
    const ids = downloads
      .filter(
        (d) =>
          selection.selected.includes(d.id) && (d.status === 'failed' || d.status === 'cancelled')
      )
      .map((d) => d.id)
    await Promise.all(ids.map((id) => window.dovira.retryDownload(id)))
    await get().refresh()
  },
  batchRemove: async (deleteFile) => {
    const ids = [...get().selection.selected]
    for (const id of ids) await window.dovira.removeDownload(id, deleteFile)
    set({ selection: EMPTY_SELECTION })
    await get().refresh()
  },
  moveSelectedToCategory: async (category, moveFile) => {
    const ids = [...get().selection.selected]
    if (ids.length === 0) return
    const res = await window.dovira.moveToCategory(ids, category, moveFile)
    await get().refresh()
    get().showToast('toast.movedCategory', { n: res.updated, category })
  },
  verifyChecksum: async (id, expected) => {
    const res = await window.dovira.verifyChecksum(id, expected ?? null)
    if (res.ok && res.sha256) {
      set((s) => ({
        downloads: s.downloads.map((d) =>
          d.id === id ? { ...d, sha256: res.sha256, sha256CheckedAt: res.checkedAt } : d
        )
      }))
    }
    return res
  },
  // v1.9 (LAN hostel cache).
  refreshLan: async () => {
    try {
      const lan = await window.dovira.lanStatus()
      set({ lan, lanPairRequest: lan.pendingPair })
    } catch {
      // Keep the last known LAN state.
    }
  },
  acceptLanPair: async () => {
    const req = get().lanPairRequest
    if (!req) return
    await window.dovira.lanPairAccept(req.instanceId)
    set({ lanPairRequest: null })
    await get().refreshLan()
  },
  rejectLanPair: async () => {
    const req = get().lanPairRequest
    if (!req) return
    await window.dovira.lanPairReject(req.instanceId)
    set({ lanPairRequest: null })
    await get().refreshLan()
  },
  // v1.8 (Signature core).
  refreshBudget: async () => {
    try {
      const budget = await window.dovira.budgetStatus()
      set({ budget })
    } catch {
      // Keep the last known budget state.
    }
  },
  verifyPublisher: async (id) => {
    const res = await window.dovira.verifyPublisher(id)
    await get().refresh()
    return res
  },
  applyCleanRename: async (id) => {
    const res = await window.dovira.applyCleanRename(id)
    await get().refresh()
    return res
  },
  undoCleanRename: async (id) => {
    const res = await window.dovira.undoCleanRename(id)
    await get().refresh()
    return res
  },
  dismissRename: async (id) => {
    await window.dovira.dismissRename(id)
    await get().refresh()
  },
  acceptCategory: async (id) => {
    await window.dovira.acceptCategory(id)
    await get().refresh()
  },
  dismissCategory: async (id) => {
    await window.dovira.dismissCategory(id)
    await get().refresh()
  },
  togglePin: async (id: string) => {
    await window.dovira.togglePin(id)
    await get().refresh()
  },
  stopRecording: async (id: string) => {
    await window.dovira.stopRecording(id)
    await get().refresh()
  },
  previewUrl: async (id: string) => {
    try {
      return await window.dovira.previewUrl(id)
    } catch {
      return null
    }
  },
  setupGuideUrl: async () => {
    try {
      return await window.dovira.setupGuideUrl()
    } catch {
      return null
    }
  },

  setFilter: (filter) => set({ filter }),
  setView: (view) => set({ view }),

  updateSettings: async (patch) => {
    try {
      const settings = await window.dovira.setSettings(patch)
      set({ settings, language: settings.language })
      get().showToast('toast.saved')
    } catch {
      get().showToast('toast.saveFailed')
    }
  },

  showToast: (key, params, action) => {
    // A toast with an action (clipboard link → Add) stays 10s so the
    // button is actually clickable; plain toasts stay 3s.
    const ttl = action ? 10_000 : 3000
    set({ toast: { key, params, at: Date.now(), action } })
    setTimeout(() => {
      set((s) => (s.toast && Date.now() - s.toast.at >= ttl - 100 ? { toast: null } : s))
    }, ttl)
  },

  cancelSchedulerCountdown: async () => {
    try {
      await window.dovira.schedulerCancel()
    } catch {
      // The countdown event clears the modal; a failed cancel is harmless.
    }
    set({ schedulerCountdown: null })
  },

  historyMissing: async () => {
    try {
      return await window.dovira.historyMissing()
    } catch {
      return []
    }
  },

  redownload: async (id) => {
    const res = await window.dovira.redownload(id)
    if (res.ok) {
      await get().refresh()
      get().showToast('toast.added')
    }
    return res
  },

  clearHistory: async () => {
    const res = await window.dovira.clearHistory()
    await get().refresh()
    return res.removed
  },

  moveToTop: async (id) => {
    await window.dovira.moveToTop(id)
    await get().refresh()
  },

  reorderDownloads: async (id, beforeId) => {
    await window.dovira.reorderDownloads(id, beforeId)
    await get().refresh()
  },

  openDialog: (url = '') => {
    set({
      dialogOpen: true,
      dialogUrl: url,
      dialogInfo: null,
      dialogPlainFile: null,
      dialogPlaylist: null,
      dialogTorrent: null,
      dialogError: null,
      dialogLoading: false
    })
    if (url.trim()) void get().fetchInfo(url)
  },
  // Dialog-first extension flow: the floating button already opened the
  // dialog via openDialog — this just records which URL came from the
  // extension, so closeDialog can discard its temp cookies file when
  // the user cancels, and so a second click replaces the dialog
  // instead of stacking one.
  openExtensionDownload: (req) => {
    set({ extensionRequest: { url: req.url } })
    get().openDialog(req.url)
  },
  // One-click paste-and-download (Cobalt-inspired): read the clipboard,
  // fetch info, and start the download with the app's defaults. A playlist,
  // a torrent, or a multi-media post opens the picker dialog instead of
  // guessing — and a failed fetch opens the dialog too, so the user sees
  // the error and can Retry.
  quickPasteDownload: async () => {
    if (get().quickPasteBusy || !get().settings) return
    set({ quickPasteBusy: true })
    let url: string
    try {
      url = (await navigator.clipboard.readText()).trim()
    } catch {
      get().showToast('quickPaste.noClipboard')
      set({ quickPasteBusy: false })
      return
    }
    if (!looksLikeUrl(url)) {
      get().showToast('quickPaste.invalid')
      set({ quickPasteBusy: false })
      return
    }
    try {
      const res = await window.dovira.fetchInfo(url)
      const current = get()
      if (!res.ok) {
        current.openDialog(url)
        return
      }
      if (res.playlist || res.torrent || (res.info?.mediaItems && res.info.mediaItems.length > 1)) {
        current.openDialog(url)
        return
      }
      if (res.plainFile) {
        const addRes = await window.dovira.addDownload(url, current.settings?.downloadDir)
        if (addRes.ok) {
          await current.refresh()
          get().showToast('toast.added')
        } else if (addRes.error === 'duplicate') {
          get().showToast('error.duplicate')
        } else {
          get().showToast('toast.infoFailed')
        }
        return
      }
      if (res.info) {
        // Next-level: AI auto quality — ON = the best available height
        // at or below the Settings cap (defaultHeightFor); OFF = the
        // Settings cap verbatim, as before.
        const settings = current.settings
        const height = settings?.autoQuality
          ? defaultHeightFor(res.info, settings)
          : Number(settings?.defaultVideoQuality ?? '1080')
        const addRes = await current.addWithOptions(
          buildMediaOptions({
            info: res.info,
            settings: current.settings,
            height,
            bitrate: current.settings?.defaultAudioBitrate ?? '192',
            saveDir: current.settings?.downloadDir ?? ''
          })
        )
        if (!addRes.ok && addRes.error === 'duplicate') {
          get().showToast('error.duplicate')
        }
        // Success toasts 'toast.added' inside addWithOptions.
        return
      }
      current.openDialog(url)
    } catch {
      get().openDialog(url)
    } finally {
      set({ quickPasteBusy: false })
    }
  },

  closeDialog: () => {
    const req = get().extensionRequest
    set({ dialogOpen: false, dialogLoading: false, extensionRequest: null })
    // Dialog-first extension flow: the user cancelled the dialog, so
    // the extension send's temp cookies file must be deleted — no
    // download started. After a successful submit the IPC handler
    // already took the request, so this is a no-op there.
    if (req) void window.dovira.dismissExtensionDownload(req.url)
  },

  openGrabber: () => set({ grabberOpen: true }),
  closeGrabber: () => set({ grabberOpen: false }),

  openWizard: () => set({ wizardOpen: true }),
  closeWizard: () => set({ wizardOpen: false }),

  // Next-level: channel subscriptions.
  loadSubscriptions: async () => {
    try {
      const subscriptions = await window.dovira.listSubscriptions()
      set({ subscriptions })
    } catch {
      // Keep the current list on a transient failure.
    }
  },
  addSubscription: async (url) => {
    const res = await window.dovira.addSubscription(url)
    if (res.ok) {
      await get().loadSubscriptions()
      get().showToast('subs.added')
    }
    return res
  },
  removeSubscription: async (id) => {
    await window.dovira.removeSubscription(id)
    await get().loadSubscriptions()
  },
  checkSubscriptions: async () => {
    set({ subscriptionsLoading: true })
    try {
      await window.dovira.checkSubscriptions()
      await get().loadSubscriptions()
      get().showToast('subs.checked')
    } finally {
      set({ subscriptionsLoading: false })
    }
  },
  checkSubscription: async (id) => {
    set({ subscriptionsLoading: true })
    try {
      await window.dovira.checkSubscription(id)
      await get().loadSubscriptions()
    } finally {
      set({ subscriptionsLoading: false })
    }
  },
  downloadSubscriptionVideo: async (subId, video) => {
    // The check only fetches titles — fetch fresh info first, so the
    // quality + subtitle auto-pick applies exactly like a pasted link.
    const res = await window.dovira.fetchInfo(video.url)
    if (!res.ok || !res.info) {
      get().showToast('toast.infoFailed')
      return
    }
    const settings = get().settings
    const height = settings?.autoQuality
      ? defaultHeightFor(res.info, settings)
      : Number(settings?.defaultVideoQuality ?? '1080')
    const addRes = await get().addWithOptions(
      buildMediaOptions({
        info: res.info,
        settings,
        height,
        bitrate: settings?.defaultAudioBitrate ?? '192',
        saveDir: settings?.downloadDir ?? ''
      })
    )
    if (addRes.ok) {
      await window.dovira.consumeSubscriptionVideo(subId, video.id)
      await get().loadSubscriptions()
    }
  },

  setDownloadSpeedLimit: async (id, kbps) => {
    try {
      const ok = await window.dovira.setDownloadSpeedLimit(id, kbps)
      if (ok) await get().refresh()
      return ok
    } catch {
      return false
    }
  },

  // v1.6 (Resilience) actions.
  setDownloadConnections: async (id, n) => {
    try {
      const ok = await window.dovira.setDownloadConnections(id, n)
      if (ok) await get().refresh()
      return ok
    } catch {
      return false
    }
  },

  resolveNameConflict: async (id, choice, applyToAll) => {
    try {
      const res = await window.dovira.resolveNameConflict(id, choice, applyToAll)
      await get().refresh()
      return res
    } catch {
      return { ok: false, resolved: 0, error: 'bridge' }
    }
  },

  confirmTorrentSelection: async (id, selected, priorities) => {
    try {
      const res = await window.dovira.confirmTorrentSelection(id, selected, priorities)
      await get().refresh()
      return res
    } catch {
      return { ok: false, error: 'bridge' }
    }
  },

  cancelTorrentSelection: async (id) => {
    try {
      const ok = await window.dovira.cancelTorrentSelection(id)
      await get().refresh()
      return ok
    } catch {
      return false
    }
  },

  reopenTorrentSelection: async (id) => {
    try {
      const ok = await window.dovira.reopenTorrentSelection(id)
      await get().refresh()
      return ok
    } catch {
      return false
    }
  },

  relinkDownload: async (id, url, force) => {
    try {
      const res = await window.dovira.relinkDownload(id, url, force === true)
      if (res.ok) await get().refresh()
      return res
    } catch {
      return { ok: false, error: 'bridge' }
    }
  },

  fetchInfo: async (url, force) => {
    const value = url.trim()
    if (!value) return
    set({
      dialogLoading: true,
      dialogInfo: null,
      dialogPlainFile: null,
      dialogPlaylist: null,
      dialogTorrent: null,
      dialogError: null,
      dialogErrorDetail: null,
      dialogUnwrappedFrom: null
    })
    // A dead bridge is NOT a download failure — say so, with its own code.
    if (typeof window.dovira === 'undefined') {
      set({ dialogError: 'bridge', dialogLoading: false })
      get().showToast('toast.infoFailed')
      return
    }
    try {
      const res = await window.dovira.fetchInfo(value, force ? { force: true } : undefined)
      // v1.6: remember when the pasted URL was a wrapper/shortener so
      // the dialog can show the real target it resolved to.
      const unwrappedFrom = res.unwrappedFrom ?? null
      if (res.ok && res.playlist) {
        set({
          dialogPlaylist: res.playlist,
          dialogLoading: false,
          dialogUnwrappedFrom: unwrappedFrom
        })
      } else if (res.ok && res.torrent) {
        set({
          dialogTorrent: res.torrent,
          dialogLoading: false,
          dialogUnwrappedFrom: unwrappedFrom
        })
      } else if (res.ok && res.info) {
        set({ dialogInfo: res.info, dialogLoading: false, dialogUnwrappedFrom: unwrappedFrom })
      } else if (res.ok && res.plainFile) {
        set({
          dialogPlainFile: res.plainFile,
          dialogLoading: false,
          dialogUnwrappedFrom: unwrappedFrom
        })
      } else {
        set({
          dialogError: res.error ?? 'unknown',
          dialogErrorDetail: res.errorDetail ?? null,
          dialogLoading: false
        })
        get().showToast('toast.infoFailed')
      }
    } catch (err) {
      // The IPC call itself threw — most commonly a bridge that died
      // mid-flight. Never let that masquerade as "download failed".
      const bridgeDead = typeof window.dovira === 'undefined'
      set({
        dialogError: bridgeDead ? 'bridge' : 'unknown',
        dialogErrorDetail: import.meta.env.DEV
          ? err instanceof Error
            ? err.message
            : String(err)
          : null,
        dialogLoading: false
      })
      get().showToast('toast.infoFailed')
    }
  },

  addWithOptions: async (opts) => {
    const res = await window.dovira.addWithOptions(opts)
    if (res.ok) {
      // Dialog-first extension flow: the IPC handler took the pending
      // request — clear the flag so a later closeDialog cannot dismiss
      // a request the queue already owns.
      set({ dialogOpen: false, extensionRequest: null })
      await get().refresh()
      get().showToast('toast.added')
    }
    return res
  },

  addPlaylist: async (items) => {
    // One toast for the whole playlist, not one per video — and the
    // per-item addWithOptions in this store would close the dialog and
    // toast on every item, so this loops the raw bridge call instead.
    let added = 0
    let failed = 0
    for (const opts of items) {
      try {
        const res = await window.dovira.addWithOptions(opts)
        if (res.ok) added++
        else failed++
      } catch {
        failed++
      }
    }
    set({ dialogOpen: false })
    await get().refresh()
    if (added > 0) get().showToast('toast.playlistAdded', { n: added })
    return { added, failed }
  },

  addThumbnailOnly: async (url, saveDir) => {
    const res = await window.dovira.addThumbnailOnly(url, saveDir)
    if (res.ok) {
      set({ dialogOpen: false })
      await get().refresh()
      get().showToast('toast.added')
    }
    return res
  },

  importBatchFile: async () => {
    try {
      const res = await window.dovira.importBatchFile()
      return res.ok ? res.urls : null
    } catch {
      return null
    }
  },

  clearDownloadArchive: async () => {
    try {
      const cleared = await window.dovira.clearDownloadArchive()
      get().showToast(cleared ? 'toast.archiveCleared' : 'settings.archiveEmpty')
      return cleared
    } catch {
      return false
    }
  },

  loadEngines: async (checkForUpdates) => {
    set({ enginesLoading: true })
    try {
      const engines = await window.dovira.listEngines(checkForUpdates)
      set({ engines, enginesLoading: false })
    } catch {
      set({ enginesLoading: false })
    }
  },

  updateEngine: async (name) => {
    const res = await window.dovira.updateEngine(name)
    if (res.ok) {
      get().showToast('toast.engineUpdated')
      await get().loadEngines(false)
    } else {
      get().showToast('toast.updateFailed')
    }
    return res
  },

  checkAppUpdate: async () => {
    try {
      const s = await window.dovira.checkAppUpdate()
      set({ appUpdate: s })
    } catch {
      // The state event carries errors; a failed IPC call leaves the
      // last known state — never blank the section.
    }
  },

  downloadAppUpdate: async () => {
    try {
      const s = await window.dovira.downloadAppUpdate()
      set({ appUpdate: s })
    } catch {
      // See checkAppUpdate.
    }
  },

  installAppUpdate: async () => {
    try {
      await window.dovira.installAppUpdate()
    } catch {
      // quitAndInstall restarts the app; a failure here leaves the
      // 'install-ready' state so the user can retry.
    }
  }
}))

export function useT(): (key: string, params?: Record<string, string | number>) => string {
  const language = useStore((s) => s.language)
  return (key: string, params?: Record<string, string | number>) => t(language, key, params)
}
