import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Sidebar from './components/Sidebar'
import DownloadCard from './components/DownloadCard'
import DetailDrawer from './components/DetailDrawer'
import SelectionBar from './components/SelectionBar'
import VirtualList from './components/VirtualList'
import HistoryPage from './components/HistoryPage'
import AssistantPage from './components/AssistantPage'
import StatusBar from './components/StatusBar'
import SettingsPage from './components/SettingsPage'
import SubscriptionsPage from './components/SubscriptionsPage'
import StudyPage from './components/StudyPage'
import AddDownloadDialog from './components/AddDownloadDialog'
import NameConflictDialog from './components/NameConflictDialog'
import LanPairDialog from './components/LanPairDialog'
import TorrentSelectionDialog from './components/TorrentSelectionDialog'
import SiteGrabberDialog from './components/SiteGrabberDialog'
import SetupWizard from './components/SetupWizard'
import StatsRow from './components/StatsRow'
import {
  IconAlert,
  IconDownload,
  IconGauge,
  IconMagnet,
  IconPause,
  IconPlay,
  IconPlus,
  IconTrash
} from './components/icons'
import { useStore, useT, type Filter, type SortMode } from './store'
import { visibleDownloads } from './util/listView'
import { CATEGORY_LIST, type CategoryFilter } from './util/categories'
import { formatSpeed } from './util/format'

const ROW_HEIGHT = 88

function App(): React.JSX.Element {
  const t = useT()
  const init = useStore((s) => s.init)
  const loaded = useStore((s) => s.loaded)
  const initError = useStore((s) => s.initError)
  const downloads = useStore((s) => s.downloads)
  const filter = useStore((s) => s.filter)
  const setFilter = useStore((s) => s.setFilter)
  const categoryFilter = useStore((s) => s.categoryFilter)
  const setCategoryFilter = useStore((s) => s.setCategoryFilter)
  const sortMode = useStore((s) => s.sortMode)
  const setSortMode = useStore((s) => s.setSortMode)
  const selection = useStore((s) => s.selection)
  const toggleSelect = useStore((s) => s.toggleSelect)
  const selectAllVisible = useStore((s) => s.selectAllVisible)
  const clearSelection = useStore((s) => s.clearSelection)
  const batchRemove = useStore((s) => s.batchRemove)
  const detailId = useStore((s) => s.detailId)
  const view = useStore((s) => s.view)
  const settings = useStore((s) => s.settings)
  const toast = useStore((s) => s.toast)
  const openDialog = useStore((s) => s.openDialog)
  const dialogOpen = useStore((s) => s.dialogOpen)
  const quickPasteDownload = useStore((s) => s.quickPasteDownload)
  const quickPasteBusy = useStore((s) => s.quickPasteBusy)
  const openGrabber = useStore((s) => s.openGrabber)
  const wizardOpen = useStore((s) => s.wizardOpen)
  const pause = useStore((s) => s.pause)
  const resume = useStore((s) => s.resume)
  const remove = useStore((s) => s.remove)
  const reorderDownloads = useStore((s) => s.reorderDownloads)
  const schedulerCountdown = useStore((s) => s.schedulerCountdown)
  const cancelSchedulerCountdown = useStore((s) => s.cancelSchedulerCountdown)

  const [url, setUrl] = useState('')
  const [error, setError] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const [draggedId, setDraggedId] = useState<string | null>(null)
  const [dropActive, setDropActive] = useState(false)
  const dropDepth = useRef(0)

  const queuePositions = useMemo(() => {
    const order = [...downloads]
      .filter((d) => d.status === 'queued' || d.status === 'paused')
      .sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt)
    const map = new Map<string, number>()
    order.forEach((d, i) => map.set(d.id, i + 1))
    return map
  }, [downloads])

  const visible = useMemo(
    () => visibleDownloads(downloads, filter, categoryFilter, sortMode),
    [downloads, filter, categoryFilter, sortMode]
  )
  const visibleIds = useMemo(() => visible.map((d) => d.id), [visible])
  const totalSpeed = useMemo(
    () =>
      downloads.filter((d) => d.status === 'downloading').reduce((sum, d) => sum + d.speedBps, 0),
    [downloads]
  )
  const pausedVisible = visible.filter((d) => d.status === 'paused')
  const downloadingVisible = visible.filter((d) => d.status === 'downloading')
  const completedVisible = visible.filter((d) => d.status === 'completed')
  const allVisibleSelected =
    visible.length > 0 && visible.every((d) => selection.selected.includes(d.id))
  const someVisibleSelected = visible.some((d) => selection.selected.includes(d.id))

  useEffect(() => {
    void init()
  }, [init])

  const effectiveTheme = useMemo(() => {
    const theme = settings?.theme ?? 'light'
    return theme === 'system'
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
        ? 'dark'
        : 'light'
      : theme
  }, [settings?.theme])

  useEffect(() => {
    document.documentElement.dataset.theme = effectiveTheme
  }, [effectiveTheme])

  // v1.5: accent family (brand green default) - CSS token swap only.
  useEffect(() => {
    document.documentElement.dataset.accent = settings?.accent ?? 'green'
  }, [settings?.accent])

  const pasteLink = useCallback((): void => {
    void (async () => {
      try {
        const text = await navigator.clipboard.readText()
        openDialog(text.trim())
      } catch {
        openDialog('')
      }
    })()
  }, [openDialog])

  // Ctrl+V opens the Add dialog with the clipboard link; Ctrl+N an empty
  // one; Ctrl+A selects the visible rows; Delete removes the selection
  // (records only); Esc clears the selection. Typing keeps normal keys.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const target = e.target as HTMLElement | null
      const typing =
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v' && !typing) {
        e.preventDefault()
        pasteLink()
        return
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n') {
        e.preventDefault()
        openDialog('')
        return
      }
      if (typing || view !== 'home') return
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
        e.preventDefault()
        selectAllVisible(visibleIds)
      } else if (e.key === 'Delete' && selection.selected.length > 0) {
        void batchRemove(false)
      } else if (e.key === 'Escape' && !detailId && selection.selected.length > 0) {
        clearSelection()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [
    openDialog,
    pasteLink,
    view,
    visibleIds,
    selectAllVisible,
    batchRemove,
    clearSelection,
    selection.selected.length,
    detailId
  ])

  // v1.5 drop overlay: drag a link or a .torrent file anywhere onto the
  // window. Links open the Add dialog; .torrent files queue directly.
  useEffect(() => {
    if (view !== 'home' || dialogOpen) return
    const hasDrop = (e: DragEvent): boolean =>
      Array.from(e.dataTransfer?.types ?? []).some(
        (ty) => ty === 'Files' || ty === 'text/uri-list' || ty === 'text/plain'
      )
    const onEnter = (e: DragEvent): void => {
      if (!hasDrop(e)) return
      dropDepth.current++
      setDropActive(true)
    }
    const onOver = (e: DragEvent): void => {
      if (hasDrop(e)) e.preventDefault()
    }
    const onLeave = (): void => {
      dropDepth.current = Math.max(0, dropDepth.current - 1)
      if (dropDepth.current === 0) setDropActive(false)
    }
    const onDrop = (e: DragEvent): void => {
      dropDepth.current = 0
      setDropActive(false)
      if (!hasDrop(e)) return
      e.preventDefault()
      const files = Array.from(e.dataTransfer?.files ?? [])
      const torrents = files.filter((f) => f.name.toLowerCase().endsWith('.torrent'))
      if (torrents.length > 0) {
        for (const f of torrents) {
          const path = window.dovira.getPathForFile(f)
          if (path) void window.dovira.addTorrentFile(path)
        }
        void useStore.getState().refresh()
        return
      }
      const uri = e.dataTransfer?.getData('text/uri-list') || e.dataTransfer?.getData('text/plain')
      const link = uri
        ?.split(/\s+/)
        .find((x) => x.trim().length > 0)
        ?.trim()
      if (link) openDialog(link)
    }
    window.addEventListener('dragenter', onEnter)
    window.addEventListener('dragover', onOver)
    window.addEventListener('dragleave', onLeave)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('dragenter', onEnter)
      window.removeEventListener('dragover', onOver)
      window.removeEventListener('dragleave', onLeave)
      window.removeEventListener('drop', onDrop)
    }
  }, [view, dialogOpen, openDialog])

  const submit = (): void => {
    const value = url.trim()
    if (!value) return
    setUrl('')
    setError(null)
    openDialog(value)
  }

  const clearFilters = (): void => {
    setFilter('all')
    setCategoryFilter('all')
  }

  const segment = (key: Filter, label: string): React.JSX.Element => (
    <button
      type="button"
      className={`seg-tab ${filter === key ? 'seg-tab-active' : ''}`}
      onClick={() => setFilter(key)}
    >
      {label}
    </button>
  )

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-[var(--bg)] text-[var(--text)]">
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        {view === 'settings' ? (
          <div className="flex-1 overflow-y-auto">
            <SettingsPage />
          </div>
        ) : view === 'history' ? (
          <div className="flex min-h-0 flex-1 flex-col">
            <HistoryPage />
          </div>
        ) : view === 'assistant' ? (
          <div className="flex min-h-0 flex-1 flex-col">
            <AssistantPage />
          </div>
        ) : view === 'subscriptions' ? (
          <div className="flex-1 overflow-y-auto px-4 py-4">
            <SubscriptionsPage />
          </div>
        ) : view === 'study' && settings?.studyModeEnabled ? (
          <div className="flex-1 overflow-y-auto px-4 py-4">
            <StudyPage />
          </div>
        ) : (
          <>
            <header className="border-b border-[var(--border)] bg-[var(--surface)] px-4 py-3">
              <div className="flex gap-2">
                <input
                  ref={inputRef}
                  className="input flex-1"
                  data-testid="add-input"
                  value={url}
                  placeholder={t('add.placeholder')}
                  onChange={(e) => {
                    setUrl(e.target.value)
                    if (error) setError(null)
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void submit()
                  }}
                />
                <button
                  className="btn btn-primary"
                  data-testid="add-button"
                  onClick={() => submit()}
                >
                  {t('add.button')}
                </button>
              </div>
              {/* v1.5 unified toolbar: segmented filter, start/pause pills,
                  sort + category, live total speed, one-click actions. */}
              <div className="toolbar-row">
                <div className="seg-tabs" role="group" aria-label={t('toolbar.filter')}>
                  {segment('all', t('sidebar.all'))}
                  {segment('downloading', t('sidebar.downloading'))}
                  {segment('completed', t('sidebar.completed'))}
                </div>
                <button
                  className="pill-btn pill-btn-accent"
                  disabled={pausedVisible.length === 0}
                  onClick={() => void Promise.all(pausedVisible.map((d) => resume(d.id)))}
                  title={t('toolbar.resumeAll')}
                  aria-label={t('toolbar.resumeAll')}
                >
                  <IconPlay size={13} /> {t('toolbar.startAll')}
                </button>
                <button
                  className="pill-btn"
                  disabled={downloadingVisible.length === 0}
                  onClick={() => void Promise.all(downloadingVisible.map((d) => pause(d.id)))}
                  title={t('toolbar.pauseAll')}
                  aria-label={t('toolbar.pauseAll')}
                >
                  <IconPause size={13} /> {t('toolbar.pauseAll')}
                </button>
                <label className="toolbar-select">
                  <span>{t('toolbar.sort')}</span>
                  <select
                    className="input selection-select"
                    value={sortMode}
                    onChange={(e) => setSortMode(e.target.value as SortMode)}
                    aria-label={t('toolbar.sort')}
                  >
                    <option value="queue">{t('toolbar.sortQueue')}</option>
                    <option value="newest">{t('toolbar.sortNewest')}</option>
                    <option value="name">{t('toolbar.sortName')}</option>
                    <option value="size">{t('toolbar.sortSize')}</option>
                  </select>
                </label>
                <label className="toolbar-select">
                  <span>{t('toolbar.category')}</span>
                  <select
                    className="input selection-select"
                    value={categoryFilter}
                    onChange={(e) => setCategoryFilter(e.target.value as CategoryFilter)}
                    aria-label={t('toolbar.category')}
                  >
                    <option value="all">{t('category.all')}</option>
                    {CATEGORY_LIST.map((c) => (
                      <option key={c} value={c}>
                        {t(`category.${c}`)}
                      </option>
                    ))}
                  </select>
                </label>
                <span className="toolbar-speed" data-testid="total-speed" title={t('stats.speed')}>
                  <IconGauge size={14} /> {formatSpeed(totalSpeed)}
                </span>
                <span className="ml-auto flex items-center gap-1">
                  <button
                    className="toolbar-btn"
                    disabled={quickPasteBusy}
                    onClick={() => void quickPasteDownload()}
                    title={t('quickPaste.pasteDownload')}
                    aria-label={t('quickPaste.pasteDownload')}
                  >
                    <IconDownload size={14} /> {t('quickPaste.pasteDownload')}
                  </button>
                  <button
                    className="toolbar-btn"
                    onClick={() => openDialog('')}
                    title={t('toolbar.new')}
                  >
                    <IconPlus size={14} /> {t('toolbar.new')}
                  </button>
                  <button
                    className="toolbar-btn"
                    disabled={completedVisible.length === 0}
                    onClick={() =>
                      void Promise.all(completedVisible.map((d) => remove(d.id, false)))
                    }
                    title={t('toolbar.removeCompleted')}
                    aria-label={t('toolbar.removeCompleted')}
                  >
                    <IconTrash size={14} /> {t('toolbar.removeCompleted')}
                  </button>
                </span>
              </div>
              <div className="mt-1.5 text-[12px] text-[var(--muted)]">
                {error ? <span className="text-[var(--danger)]">{error}</span> : t('add.hint')}
              </div>
            </header>

            <main className="flex min-h-0 flex-1 flex-col px-4 py-3">
              {!loaded ? (
                <div className="flex h-full items-center justify-center">
                  <div className="text-[13px] text-[var(--muted)]">{t('app.loading')}</div>
                </div>
              ) : visible.length === 0 && initError ? (
                <div className="flex h-full items-center justify-center">
                  <div className="card mx-auto w-full max-w-[420px] p-8 text-center">
                    <div className="empty-icon text-[var(--danger)]">
                      <IconAlert size={28} />
                    </div>
                    <div className="mt-4 text-[14px] leading-relaxed text-[var(--danger)]">
                      {initError === 'bridge'
                        ? t('settings.bridgeError')
                        : initError === 'initTimeout'
                          ? t('settings.initTimeoutError')
                          : t('settings.loadError')}
                    </div>
                    <button className="btn btn-primary mt-5" onClick={() => void init()}>
                      {t('settings.retry')}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="mx-auto flex min-h-0 w-full max-w-[920px] flex-1 flex-col">
                  {downloads.length > 0 && <StatsRow />}
                  <SelectionBar />
                  {downloads.length === 0 ? (
                    <div className="flex flex-1 items-center justify-center py-8">
                      <div className="card mx-auto w-full max-w-[460px] p-8 text-center">
                        <div className="empty-icon">
                          <IconDownload size={28} />
                        </div>
                        <div className="mt-4 text-[16px] font-medium">{t('empty.title')}</div>
                        <div className="mx-auto mt-1 max-w-[340px] text-[13px] text-[var(--muted)]">
                          {t('empty.hint')}
                        </div>
                        <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
                          <button className="btn btn-primary" onClick={pasteLink}>
                            {t('empty.pasteLink')}
                          </button>
                          <button className="btn" onClick={openGrabber}>
                            {t('empty.grabber')}
                          </button>
                          <span className="kbd">Ctrl+V</span>
                        </div>
                        <div className="mt-4 flex items-center justify-center gap-2 text-[12px] text-[var(--muted)]">
                          <IconMagnet size={14} /> {t('empty.dropHint')}
                        </div>
                      </div>
                    </div>
                  ) : visible.length === 0 ? (
                    <div className="flex flex-1 items-center justify-center py-8">
                      <div className="card mx-auto w-full max-w-[420px] p-8 text-center">
                        <div className="empty-icon">
                          <IconDownload size={28} />
                        </div>
                        <div className="mt-4 text-[16px] font-medium">
                          {t('empty.filteredTitle')}
                        </div>
                        <div className="mx-auto mt-1 max-w-[320px] text-[13px] text-[var(--muted)]">
                          {t('empty.filteredHint')}
                        </div>
                        <button className="btn btn-primary mt-5" onClick={clearFilters}>
                          {t('empty.clearFilters')}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="list-head">
                        <label className="dl-check" title={t('selection.selectAll')}>
                          <input
                            type="checkbox"
                            checked={allVisibleSelected}
                            ref={(el) => {
                              if (el) el.indeterminate = !allVisibleSelected && someVisibleSelected
                            }}
                            onChange={() =>
                              allVisibleSelected ? clearSelection() : selectAllVisible(visibleIds)
                            }
                            aria-label={t('selection.selectAll')}
                          />
                        </label>
                        <span>{t('list.count', { n: visible.length })}</span>
                        {selection.selected.length > 0 && (
                          <span className="text-[var(--accent)]">
                            {t('selection.count', { n: selection.selected.length })}
                          </span>
                        )}
                      </div>
                      <VirtualList
                        items={visible}
                        rowHeight={ROW_HEIGHT}
                        dropActive={draggedId !== null}
                        onDropToEnd={() => {
                          if (draggedId) void reorderDownloads(draggedId, null)
                          setDraggedId(null)
                        }}
                        renderItem={(d) => (
                          <DownloadCard
                            d={d}
                            queuePosition={queuePositions.get(d.id)}
                            selected={selection.selected.includes(d.id)}
                            onToggleSelect={(shift) => toggleSelect(d.id, visibleIds, shift)}
                            draggable={sortMode === 'queue'}
                            dragging={draggedId === d.id}
                            onDragStart={() => setDraggedId(d.id)}
                            onDragEnd={() => setDraggedId(null)}
                            onDropOn={() => {
                              if (draggedId && draggedId !== d.id) {
                                void reorderDownloads(draggedId, d.id)
                              }
                              setDraggedId(null)
                            }}
                          />
                        )}
                      />
                    </>
                  )}
                </div>
              )}
            </main>
          </>
        )}
        <StatusBar />
      </div>

      <DetailDrawer />
      <AddDownloadDialog />
      <NameConflictDialog />
      <LanPairDialog />
      <TorrentSelectionDialog />
      <SiteGrabberDialog />

      {dropActive && (
        <div className="drop-overlay" data-testid="drop-overlay">
          <div className="drop-overlay-card">
            <IconDownload size={36} />
            <div className="drop-overlay-title">{t('drop.title')}</div>
            <div className="drop-overlay-hint">{t('drop.hint')}</div>
          </div>
        </div>
      )}

      {loaded && settings && (!settings.setupCompleted || wizardOpen) && <SetupWizard />}

      {toast && (
        <div className="fixed bottom-12 left-1/2 z-50 flex -translate-x-1/2 items-center gap-3 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-4 py-2 text-[13px] shadow-xl">
          <span>{t(toast.key, toast.params)}</span>
          {toast.action && (
            <button
              className="btn btn-primary btn-sm"
              onClick={() => openDialog(toast.action?.url ?? '')}
            >
              {t(toast.action.labelKey)}
            </button>
          )}
        </div>
      )}

      {schedulerCountdown && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
          <div className="card mx-4 w-full max-w-[420px] p-6 text-center">
            <div className="text-[16px] font-semibold">
              {schedulerCountdown.action === 'shutdown'
                ? t('scheduler.countdownShutdown', { seconds: schedulerCountdown.secondsLeft })
                : t('scheduler.countdownSleep', { seconds: schedulerCountdown.secondsLeft })}
            </div>
            <div className="mt-2 text-[13px] text-[var(--muted)]">
              {t('scheduler.countdownNote')}
            </div>
            <button
              className="btn btn-primary mt-5"
              onClick={() => void cancelSchedulerCountdown()}
            >
              {t('scheduler.cancel')}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

export default App
