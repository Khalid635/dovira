import { useEffect, useState } from 'react'
import { useStore, useT } from '../store'
import {
  dataCostTaka,
  formatBytes,
  formatEta,
  formatSpeed,
  formatTaka,
  formatTime,
  errorKey
} from '../util/format'
import { errorAction, errorActionKey } from '../util/errorActions'
import { speedGraphPolyline } from '../util/graph'
import { countDownloadedPieces, percentOf } from '../util/pieces'
import { CATEGORY_LIST, categoryOf } from '../util/categories'
import type {
  DownloadCategory,
  DownloadInfo,
  FileChecksumResult,
  LanShareInfo,
  PublisherVerifyResult,
  RelinkResult
} from '../../../main/types'
import ChunkMap from './ChunkMap'
import {
  IconCheck,
  IconClose,
  IconCopy,
  IconExternal,
  IconFolder,
  IconGauge,
  IconPause,
  IconPlay,
  IconRetry,
  IconShield,
  IconTrash
} from './icons'

// Stable empty samples reference (see DownloadCard: a fresh [] per render
// would loop useSyncExternalStore into React #185).
const EMPTY_SPEED_SAMPLES: number[] = []

function CopyRow({
  label,
  value,
  mono = false
}: {
  label: string
  value: string
  mono?: boolean
}): React.JSX.Element {
  const [copied, setCopied] = useState(false)
  return (
    <div className="drawer-row">
      <span className="drawer-row-label">{label}</span>
      <span className={`drawer-row-value ${mono ? 'font-mono' : ''}`} title={value}>
        {value}
      </span>
      <button
        className="icon-btn icon-btn-sm"
        title={label}
        onClick={() => {
          void navigator.clipboard.writeText(value).then(() => {
            setCopied(true)
            window.setTimeout(() => setCopied(false), 1200)
          })
        }}
      >
        {copied ? <IconCheck size={13} /> : <IconCopy size={13} />}
      </button>
    </div>
  )
}

/**
 * v1.5: task detail drawer. Everything the old expanded card carried,
 * plus the new engine truth: piece map, connections, seeders, retries,
 * category move, and SHA-256 verification. Slides in from the right;
 * Esc or the backdrop closes it.
 */
export default function DetailDrawer(): React.JSX.Element | null {
  const d = useStore((s) => s.downloads.find((x) => x.id === s.detailId) ?? null)
  if (!d) return null
  // Keyed by id: switching rows remounts the body, so its local state
  // (checksum result, category pick) starts from the new row.
  return <DrawerBody key={d.id} d={d} />
}

function DrawerBody({ d }: { d: DownloadInfo }): React.JSX.Element {
  const t = useT()
  const closeDetail = useStore((s) => s.closeDetail)
  const samples = useStore((s) => s.speedHistory[d.id] ?? EMPTY_SPEED_SAMPLES)
  const pause = useStore((s) => s.pause)
  const resume = useStore((s) => s.resume)
  const retry = useStore((s) => s.retry)
  const remove = useStore((s) => s.remove)
  const verifyChecksum = useStore((s) => s.verifyChecksum)
  const settings = useStore((s) => s.settings)
  const setDownloadSpeedLimit = useStore((s) => s.setDownloadSpeedLimit)
  const setDownloadConnections = useStore((s) => s.setDownloadConnections)
  const resolveNameConflict = useStore((s) => s.resolveNameConflict)
  const relinkDownload = useStore((s) => s.relinkDownload)
  const reopenTorrentSelection = useStore((s) => s.reopenTorrentSelection)
  // v1.8 (Signature core).
  const verifyPublisher = useStore((s) => s.verifyPublisher)
  const applyCleanRename = useStore((s) => s.applyCleanRename)
  const undoCleanRename = useStore((s) => s.undoCleanRename)
  const dismissRename = useStore((s) => s.dismissRename)
  const acceptCategory = useStore((s) => s.acceptCategory)
  const dismissCategory = useStore((s) => s.dismissCategory)
  const duplicateOf = useStore((s) =>
    d.duplicateOfId ? (s.downloads.find((x) => x.id === d.duplicateOfId) ?? null) : null
  )
  const [publisherResult, setPublisherResult] = useState<PublisherVerifyResult | null>(null)
  const [publisherBusy, setPublisherBusy] = useState(false)
  const [renameBusy, setRenameBusy] = useState(false)
  // v2.0: Study-pack drawer actions.
  const [studyBusy, setStudyBusy] = useState(false)
  const [studyNotes, setStudyNotes] = useState<string | null>(null)
  const showToast = useStore((s) => s.showToast)
  const [expected, setExpected] = useState('')
  const [checksum, setChecksum] = useState<FileChecksumResult | null>(null)
  const [checksumBusy, setChecksumBusy] = useState(false)
  const [category, setCategory] = useState<DownloadCategory>(() => categoryOf(d))
  const [moveFile, setMoveFile] = useState(true)
  // v1.6: relink form + connection tuner local state.
  const [relinkOpen, setRelinkOpen] = useState(false)
  const [relinkUrl, setRelinkUrl] = useState('')
  const [relinkBusy, setRelinkBusy] = useState(false)
  const [relinkResult, setRelinkResult] = useState<RelinkResult | null>(null)
  const [connValue, setConnValue] = useState(d.connectionsOverride)
  // v1.9: LAN QR share (completed rows only).
  const [lanShare, setLanShare] = useState<LanShareInfo | null>(null)
  const [lanShareActive, setLanShareActive] = useState<{
    expiresAt: number
    downloadCount: number
  } | null>(null)
  const [lanShareBusy, setLanShareBusy] = useState(false)
  const [lanShareCopied, setLanShareCopied] = useState(false)
  useEffect(() => {
    if (d.status !== 'completed') return
    let cancelled = false
    void window.dovira
      .lanShareStatus(d.id)
      .then((st) => {
        if (!cancelled) setLanShareActive(st)
      })
      .catch(() => {
        // No share — the create button still renders.
      })
    return () => {
      cancelled = true
    }
  }, [d.id, d.status])
  const createLanShare = (): void => {
    setLanShareBusy(true)
    void window.dovira
      .lanCreateShare(d.id, 60)
      .then((info) => {
        setLanShare(info)
        if (info)
          setLanShareActive({ expiresAt: info.expiresAt, downloadCount: info.downloadCount })
      })
      .finally(() => setLanShareBusy(false))
  }
  const stopLanShare = (): void => {
    setLanShareBusy(true)
    void window.dovira
      .lanStopShare(d.id)
      .then(() => {
        setLanShare(null)
        setLanShareActive(null)
      })
      .finally(() => setLanShareBusy(false))
  }
  const copyLanShare = async (): Promise<void> => {
    if (!lanShare) return
    try {
      await navigator.clipboard.writeText(lanShare.url)
      setLanShareCopied(true)
      setTimeout(() => setLanShareCopied(false), 2000)
    } catch {
      // Link stays selectable in the input.
    }
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') closeDetail()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [closeDetail])

  const pct = percentOf(d.doneBytes, d.totalBytes)
  const piecesDone = countDownloadedPieces(d.pieceBitfield, d.numPieces)
  const isTorrent =
    d.url.startsWith('magnet:') || d.url.toLowerCase().split('?')[0].endsWith('.torrent')
  const effLimit = d.speedLimitKBps > 0 ? d.speedLimitKBps : (settings?.speedLimitKBps ?? 0)

  const runChecksum = (): void => {
    setChecksumBusy(true)
    void verifyChecksum(d.id, expected.trim() ? expected.trim() : null)
      .then((res) => setChecksum(res))
      .finally(() => setChecksumBusy(false))
  }

  const applyCategory = (): void => {
    void window.dovira.moveToCategory([d.id], category, moveFile).then(() => {
      void useStore.getState().refresh()
    })
  }

  // v1.6: relink is for plain-file (aria2) rows that failed or stalled.
  const canRelink =
    d.engine === 'aria2' &&
    !isTorrent &&
    (d.status === 'failed' || d.status === 'paused' || d.status === 'downloading')
  const runRelink = (force: boolean): void => {
    const url = relinkUrl.trim()
    if (!url) return
    setRelinkBusy(true)
    void relinkDownload(d.id, url, force)
      .then((res) => {
        setRelinkResult(res)
        if (res.ok) {
          setRelinkOpen(false)
          setRelinkUrl('')
        }
      })
      .finally(() => setRelinkBusy(false))
  }
  const action = errorAction(d.errorCode)
  const actionKey = errorActionKey(d.errorCode)

  // v1.8 (Signature core) derived state.
  const costBytes = d.totalBytes > 0 ? d.totalBytes : d.doneBytes
  const cost = dataCostTaka(costBytes, settings?.dataRatePerGb ?? 0)
  const isGithubRelease = /github\.com\/[^/]+\/[^/]+\/releases\/download\//i.test(d.url)
  const showPublisher =
    d.status === 'completed' &&
    (isGithubRelease || d.publisherVerified !== null || d.publisherSha256 !== null)
  const runPublisherVerify = (): void => {
    setPublisherBusy(true)
    void verifyPublisher(d.id)
      .then((res) => setPublisherResult(res))
      .finally(() => setPublisherBusy(false))
  }
  // v2.0: Study-pack actions for a completed video.
  const runStudyNotes = async (): Promise<void> => {
    setStudyBusy(true)
    try {
      const res = await window.dovira.studyReadNotes(d.id)
      if (res.ok && res.markdown) setStudyNotes(res.markdown)
      else showToast('toast.studyNoNotes')
    } finally {
      setStudyBusy(false)
    }
  }
  const runStudyTranslate = async (): Promise<void> => {
    setStudyBusy(true)
    try {
      const res = await window.dovira.studyTranslate(d.id)
      if (res.ok) showToast('toast.studyTranslated', { filename: d.filename, n: res.translated ?? 0 })
      else if (res.error === 'no-provider') showToast('toast.studyNoProvider')
      else if (res.error === 'already-bangla') showToast('toast.studyAlreadyBangla')
      else showToast('toast.studyFailed')
    } finally {
      setStudyBusy(false)
    }
  }
  const runStudyAnki = async (): Promise<void> => {
    setStudyBusy(true)
    try {
      const res = await window.dovira.studyExportAnki({ downloadId: d.id })
      if (res.ok && res.path) {
        showToast('toast.studyAnkiDone', { n: res.cards ?? 0 })
        void window.dovira.showPathInFolder(res.path)
      } else {
        showToast('toast.studyFailed')
      }
    } finally {
      setStudyBusy(false)
    }
  }

  const runRename = (fn: (id: string) => Promise<unknown>): void => {
    setRenameBusy(true)
    void fn(d.id).finally(() => setRenameBusy(false))
  }

  return (
    <>
      <div className="drawer-backdrop" onClick={closeDetail} />
      <aside className="detail-drawer" data-testid="detail-drawer" aria-label={t('drawer.title')}>
        <div className="drawer-head">
          <div className="min-w-0 flex-1">
            <div className="truncate text-[15px] font-semibold" title={d.filename}>
              {d.filename}
            </div>
            <div className="mt-0.5 truncate text-[12px] text-[var(--muted)]">
              {d.title ?? d.site ?? d.url}
            </div>
          </div>
          <span className={`badge badge-${d.status}`}>{t(`status.${d.status}`)}</span>
          <button className="icon-btn" title={t('drawer.close')} onClick={closeDetail}>
            <IconClose size={16} />
          </button>
        </div>

        <div className="drawer-body">
          <section className="drawer-section">
            <div className="drawer-statusline">
              <span className="text-[20px] font-semibold tabular-nums">
                {pct === null ? '—' : `${Math.floor(pct)}%`}
              </span>
              <span className="text-[12px] tabular-nums text-[var(--muted)]">
                {formatBytes(d.doneBytes)}
                {d.totalBytes > 0 ? ` / ${formatBytes(d.totalBytes)}` : ''}
                {d.status === 'downloading'
                  ? ` · ${formatSpeed(d.speedBps)} · ETA ${formatEta(d.etaSeconds)}`
                  : ''}
              </span>
            </div>
            <ChunkMap d={d} buckets={96} tall />
            {samples.length > 1 && (
              <div className="mt-3">
                <div className="mb-1 text-[12px] text-[var(--muted)]">
                  {t('card.speedGraph')} · {formatSpeed(d.speedBps)}
                </div>
                <svg
                  width="100%"
                  height="48"
                  viewBox="0 0 100 48"
                  preserveAspectRatio="none"
                  role="img"
                  aria-label={t('card.speedGraph')}
                >
                  <polyline
                    points={speedGraphPolyline(samples, 100, 48)}
                    fill="none"
                    stroke="var(--accent)"
                    strokeWidth="1.5"
                    vectorEffect="non-scaling-stroke"
                  />
                </svg>
              </div>
            )}
            {d.budgetPaused && (
              <div className="drawer-note" data-testid="budget-paused-note">
                <span className="badge badge-budget">{t('card.budgetPaused')}</span>{' '}
                {t('drawer.budgetPausedNote')}
              </div>
            )}
            <div className="drawer-actions">
              {d.status === 'downloading' && (
                <button className="btn btn-sm" onClick={() => void pause(d.id)}>
                  <IconPause size={14} /> {t('card.pause')}
                </button>
              )}
              {d.status === 'paused' && (
                <button className="btn btn-primary btn-sm" onClick={() => void resume(d.id)}>
                  <IconPlay size={14} /> {t('card.resume')}
                </button>
              )}
              {(d.status === 'failed' || d.status === 'cancelled') && (
                <button className="btn btn-primary btn-sm" onClick={() => void retry(d.id)}>
                  <IconRetry size={14} /> {t('card.retry')}
                </button>
              )}
              {canRelink && d.status !== 'failed' && (
                <button className="btn btn-sm" onClick={() => setRelinkOpen((v) => !v)}>
                  {t('drawer.relink')}
                </button>
              )}
              {d.status === 'completed' && (
                <>
                  <button
                    className="btn btn-primary btn-sm"
                    onClick={() => void window.dovira.openFile(d.id)}
                  >
                    <IconExternal size={14} /> {t('card.open')}
                  </button>
                  <button
                    className="btn btn-sm"
                    onClick={() => void window.dovira.showInFolder(d.id)}
                  >
                    <IconFolder size={14} /> {t('card.showInFolder')}
                  </button>
                </>
              )}
              <button
                className="btn btn-sm btn-danger-ghost ml-auto"
                onClick={() => {
                  void remove(d.id, window.confirm(t('card.confirmDeleteFile'))).then(closeDetail)
                }}
              >
                <IconTrash size={14} /> {t('card.remove')}
              </button>
            </div>
            {d.status === 'failed' && (
              <div className="drawer-error">
                {t(errorKey(d.errorCode))}
                {actionKey && <div className="drawer-error-action">{t(actionKey)}</div>}
                {d.errorMessage && <div className="drawer-error-detail">{d.errorMessage}</div>}
                <div className="drawer-error-buttons">
                  {canRelink && (
                    <button
                      className="btn btn-primary btn-sm"
                      data-testid="relink-open"
                      onClick={() => setRelinkOpen((v) => !v)}
                    >
                      {t('drawer.relink')}
                    </button>
                  )}
                  {action === 'free-space' && (
                    <button
                      className="btn btn-sm"
                      onClick={() => void window.dovira.showInFolder(d.id)}
                    >
                      <IconFolder size={14} /> {t('card.showInFolder')}
                    </button>
                  )}
                </div>
              </div>
            )}
            {d.nameConflict && (
              <div className="drawer-conflict" data-testid="drawer-conflict">
                <div className="font-medium">{t('conflict.title')}</div>
                <p className="drawer-note">
                  {t('conflict.body', { filename: d.filename })}
                  {d.conflictExistingSize !== null &&
                    ` ${t('conflict.existing', {
                      size: formatBytes(d.conflictExistingSize),
                      date: d.conflictExistingAt ? formatTime(d.conflictExistingAt) : ''
                    })}`}
                </p>
                {d.conflictOwnedLive && <p className="drawer-note">{t('conflict.ownedLive')}</p>}
                <div className="drawer-error-buttons">
                  <button
                    className="btn btn-primary btn-sm"
                    disabled={d.conflictOwnedLive}
                    onClick={() => void resolveNameConflict(d.id, 'overwrite', false)}
                  >
                    {t('conflict.overwrite')}
                  </button>
                  <button
                    className="btn btn-sm"
                    onClick={() => void resolveNameConflict(d.id, 'rename', false)}
                  >
                    {t('conflict.rename')}
                  </button>
                  <button
                    className="btn btn-sm"
                    onClick={() => void resolveNameConflict(d.id, 'skip', false)}
                  >
                    {t('conflict.skip')}
                  </button>
                </div>
              </div>
            )}
            {canRelink && (relinkOpen || relinkResult?.error === 'relink-mismatch') && (
              <div className="drawer-relink" data-testid="relink-form">
                <div className="font-medium">{t('drawer.relinkTitle')}</div>
                <p className="drawer-note">{t('drawer.relinkHint')}</p>
                <input
                  className="input mt-2 w-full text-[12px]"
                  placeholder={t('drawer.relinkPlaceholder')}
                  value={relinkUrl}
                  onChange={(e) => setRelinkUrl(e.target.value)}
                  aria-label={t('drawer.relinkTitle')}
                  data-testid="relink-input"
                />
                {relinkResult && !relinkResult.ok && relinkResult.error === 'relink-mismatch' && (
                  <div className="drawer-error mt-2" data-testid="relink-mismatch">
                    {t('drawer.relinkMismatch', {
                      probed:
                        relinkResult.probedSize !== null && relinkResult.probedSize !== undefined
                          ? formatBytes(relinkResult.probedSize)
                          : '?',
                      current:
                        relinkResult.currentSize !== null && relinkResult.currentSize !== undefined
                          ? formatBytes(relinkResult.currentSize)
                          : '?'
                    })}
                    <div className="drawer-error-buttons">
                      <button
                        className="btn btn-sm"
                        disabled={relinkBusy}
                        onClick={() => runRelink(true)}
                      >
                        {t('drawer.relinkRestart')}
                      </button>
                    </div>
                  </div>
                )}
                {relinkResult && !relinkResult.ok && relinkResult.error !== 'relink-mismatch' && (
                  <div className="drawer-error mt-2">{t('drawer.relinkFailed')}</div>
                )}
                {relinkResult?.ok && (
                  <div className="drawer-note mt-2" data-testid="relink-ok">
                    {relinkResult.resumed ? t('drawer.relinkResumed') : t('drawer.relinkStarted')}
                  </div>
                )}
                <div className="drawer-error-buttons">
                  <button
                    className="btn btn-primary btn-sm"
                    data-testid="relink-submit"
                    disabled={relinkBusy || !relinkUrl.trim()}
                    onClick={() => runRelink(false)}
                  >
                    {relinkBusy ? t('drawer.relinkChecking') : t('drawer.relinkSubmit')}
                  </button>
                </div>
              </div>
            )}
          </section>

          <section className="drawer-section">
            <h3 className="drawer-section-title">{t('drawer.engine')}</h3>
            {d.numPieces > 0 ? (
              <div className="drawer-grid">
                <span>{t('drawer.pieces')}</span>
                <span className="tabular-nums">
                  {piecesDone} / {d.numPieces}
                  {d.pieceLength > 0 ? ` · ${formatBytes(d.pieceLength)}` : ''}
                </span>
                <span>{t('drawer.connections')}</span>
                <span className="tabular-nums">{d.connections}</span>
                {isTorrent && (
                  <>
                    <span>{t('drawer.seeders')}</span>
                    <span className="tabular-nums">{d.seeders}</span>
                  </>
                )}
                <span>{t('drawer.retries')}</span>
                <span className="tabular-nums">{d.retryCount}</span>
              </div>
            ) : (
              <p className="drawer-note">{t('drawer.noPieces')}</p>
            )}
            {!isTorrent && (
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 text-[12px] text-[var(--muted)]">
                  <IconGauge size={13} /> {t('download.speedLimit')}
                </span>
                <div className="seg-tabs" role="group" aria-label={t('download.speedLimit')}>
                  <button
                    type="button"
                    className={`seg-tab ${d.speedLimitKBps === 0 ? 'seg-tab-active' : ''}`}
                    onClick={() => void setDownloadSpeedLimit(d.id, 0)}
                  >
                    {t('download.speedLimitGlobal')}
                  </button>
                  {[100, 500, 1024].map((kbps) => (
                    <button
                      key={kbps}
                      type="button"
                      className={`seg-tab ${d.speedLimitKBps === kbps ? 'seg-tab-active' : ''}`}
                      onClick={() => void setDownloadSpeedLimit(d.id, kbps)}
                    >
                      {formatSpeed(kbps * 1024)}
                    </button>
                  ))}
                </div>
                {effLimit > 0 && (
                  <span className="badge badge-downloading">
                    {t('status.limited')} · {formatSpeed(effLimit * 1024)}
                  </span>
                )}
              </div>
            )}
            {isTorrent && d.torrentFiles.length > 0 && (
              <div className="mt-3" data-testid="torrent-files-summary">
                <div className="drawer-grid">
                  <span>{t('drawer.torrentFiles')}</span>
                  <span className="tabular-nums">
                    {t('drawer.torrentFilesValue', {
                      selected: d.torrentSelected.length,
                      total: d.torrentFiles.length
                    })}
                  </span>
                  <span>{t('drawer.peers')}</span>
                  <span className="tabular-nums">{d.peers}</span>
                  <span>{t('drawer.leechers')}</span>
                  <span className="tabular-nums">{d.leechers}</span>
                  <span>{t('drawer.uploadSpeed')}</span>
                  <span className="tabular-nums">{formatSpeed(d.uploadSpeedBps)}</span>
                  <span>{t('drawer.uploaded')}</span>
                  <span className="tabular-nums">{formatBytes(d.uploadBytes)}</span>
                  <span>{t('drawer.ratio')}</span>
                  <span className="tabular-nums">{d.ratio.toFixed(2)}</span>
                  <span>{t('drawer.fastestPeer')}</span>
                  <span className="tabular-nums">
                    ↓ {formatSpeed(d.topPeerDownBps)} · ↑ {formatSpeed(d.topPeerUpBps)}
                  </span>
                  <span>{t('drawer.dht')}</span>
                  <span>
                    {d.dhtEnabled === null
                      ? t('drawer.dhtUnknown')
                      : d.dhtEnabled
                        ? t('drawer.dhtOn')
                        : t('drawer.dhtOff')}
                  </span>
                </div>
                {['queued', 'paused', 'failed'].includes(d.status) && (
                  <button
                    type="button"
                    className="btn btn-sm mt-2"
                    onClick={() => void reopenTorrentSelection(d.id)}
                    data-testid="torrent-reopen-selection"
                  >
                    {t('drawer.changeSelection')}
                  </button>
                )}
              </div>
            )}
            {d.engine === 'aria2' && !isTorrent && (
              <div className="drawer-tuner" data-testid="conn-tuner">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[12px] text-[var(--muted)]">
                    {t('drawer.connectionsTuner')}
                  </span>
                  <span className="badge badge-downloading tabular-nums">
                    {connValue === 0 ? t('drawer.connectionsAuto') : connValue}
                  </span>
                  {d.status === 'downloading' && (
                    <span className="text-[12px] tabular-nums text-[var(--muted)]">
                      {t('card.connections', { n: d.connections })}
                    </span>
                  )}
                </div>
                <div className="mt-2 flex items-center gap-2">
                  <input
                    type="range"
                    min={1}
                    max={32}
                    step={1}
                    value={connValue === 0 ? 16 : connValue}
                    disabled={connValue === 0}
                    onChange={(e) => setConnValue(Number(e.target.value))}
                    onMouseUp={() => void setDownloadConnections(d.id, connValue)}
                    onKeyUp={() => void setDownloadConnections(d.id, connValue)}
                    aria-label={t('drawer.connectionsTuner')}
                    data-testid="conn-slider"
                    className="flex-1"
                  />
                  <label className="selection-check">
                    <input
                      type="checkbox"
                      checked={connValue === 0}
                      onChange={(e) => {
                        const v = e.target.checked ? 0 : 16
                        setConnValue(v)
                        void setDownloadConnections(d.id, v)
                      }}
                    />
                    {t('drawer.connectionsAuto')}
                  </label>
                </div>
                <p className="drawer-note">{t('drawer.connectionsHint')}</p>
              </div>
            )}
          </section>

          <section className="drawer-section">
            <h3 className="drawer-section-title">{t('drawer.file')}</h3>
            <CopyRow label={t('card.url')} value={d.url} />
            <CopyRow label={t('dialog.saveTo')} value={d.savePath} />
            <div className="drawer-grid">
              <span>{t('card.format')}</span>
              <span>{d.formatLabel ?? '—'}</span>
              <span>{t('card.size')}</span>
              <span>{d.totalBytes > 0 ? formatBytes(d.totalBytes) : t('status.unknownSize')}</span>
              <span>{t('card.added')}</span>
              <span>{d.createdAt ? formatTime(d.createdAt) : '—'}</span>
              {d.completedAt && (
                <>
                  <span>{t('status.completed')}</span>
                  <span>{formatTime(d.completedAt)}</span>
                </>
              )}
              {cost !== null && costBytes > 0 && (
                <>
                  <span>{t('drawer.dataCost')}</span>
                  <span className="tabular-nums" data-testid="drawer-cost">
                    ≈{formatTaka(cost)}
                  </span>
                </>
              )}
              {d.isLocal && (
                <>
                  <span>{t('drawer.route')}</span>
                  <span>
                    <span className="badge badge-local">{t('card.local')}</span>{' '}
                    {t('drawer.localRoute')}
                  </span>
                </>
              )}
            </div>
            {d.duplicateOfId && (
              <div className="drawer-note" data-testid="duplicate-note">
                {t('drawer.duplicateContent', {
                  name: duplicateOf?.filename ?? t('drawer.duplicateUnknown')
                })}
              </div>
            )}
            {d.categorySuggested && d.categorySuggested !== categoryOf(d) && (
              <div className="drawer-note" data-testid="category-suggestion">
                {t('drawer.categorySuggestion', {
                  category: t(`category.${d.categorySuggested}`)
                })}
                <div className="drawer-error-buttons">
                  <button
                    className="btn btn-primary btn-sm"
                    onClick={() => void acceptCategory(d.id)}
                  >
                    {t('drawer.categoryAccept')}
                  </button>
                  <button className="btn btn-sm" onClick={() => void dismissCategory(d.id)}>
                    {t('drawer.categoryDismiss')}
                  </button>
                </div>
              </div>
            )}
            {d.suggestedName && (
              <div className="drawer-note" data-testid="rename-suggestion">
                <div>{t('drawer.renameSuggestion')}</div>
                <div className="mt-1 font-mono text-[12px]" title={d.suggestedName}>
                  {d.filename} → {d.suggestedName}
                </div>
                <div className="drawer-error-buttons">
                  <button
                    className="btn btn-primary btn-sm"
                    disabled={renameBusy}
                    onClick={() => runRename(applyCleanRename)}
                  >
                    {t('drawer.renameApply')}
                  </button>
                  <button
                    className="btn btn-sm"
                    disabled={renameBusy}
                    onClick={() => void dismissRename(d.id)}
                  >
                    {t('drawer.renameDismiss')}
                  </button>
                </div>
              </div>
            )}
            {!d.suggestedName && d.originalFilename && (
              <div className="drawer-note" data-testid="rename-applied">
                {t('drawer.renameApplied', { name: d.originalFilename })}
                <div className="drawer-error-buttons">
                  <button
                    className="btn btn-sm"
                    disabled={renameBusy}
                    onClick={() => runRename(undoCleanRename)}
                  >
                    {t('drawer.renameUndo')}
                  </button>
                </div>
              </div>
            )}
            {/* v2.0: Study-pack actions (Study mode + completed video only). */}
            {settings?.studyModeEnabled && d.kind === 'video' && d.status === 'completed' && (
              <div className="drawer-note" data-testid="drawer-study">
                <div>{t('drawer.study')}</div>
                {d.courseModule && (
                  <div className="mt-1 text-[12px] text-[var(--muted)]">
                    {t('drawer.studyCourse', { module: d.courseModule })}
                  </div>
                )}
                <div className="drawer-error-buttons">
                  <button
                    className="btn btn-sm"
                    disabled={studyBusy}
                    onClick={() => void runStudyNotes()}
                  >
                    {t('study.viewNotes')}
                  </button>
                  <button
                    className="btn btn-sm"
                    disabled={studyBusy}
                    onClick={() => void runStudyTranslate()}
                  >
                    {t('study.translateBn')}
                  </button>
                  <button
                    className="btn btn-sm"
                    disabled={studyBusy}
                    onClick={() => void runStudyAnki()}
                  >
                    {t('study.exportAnki')}
                  </button>
                </div>
                {studyNotes && (
                  <pre className="mt-2 max-h-[220px] overflow-y-auto whitespace-pre-wrap text-[12px] leading-relaxed">
                    {studyNotes}
                  </pre>
                )}
              </div>
            )}
            <div className="drawer-category">
              <span className="drawer-row-label">{t('drawer.category')}</span>
              <select
                className="input selection-select"
                value={category}
                onChange={(e) => setCategory(e.target.value as DownloadCategory)}
                aria-label={t('drawer.category')}
              >
                {CATEGORY_LIST.map((c) => (
                  <option key={c} value={c}>
                    {t(`category.${c}`)}
                  </option>
                ))}
              </select>
              <label className="selection-check">
                <input
                  type="checkbox"
                  checked={moveFile}
                  onChange={(e) => setMoveFile(e.target.checked)}
                />
                {t('selection.moveFile')}
              </label>
              <button className="btn btn-primary btn-sm" onClick={applyCategory}>
                {t('selection.move')}
              </button>
            </div>
          </section>

          {d.status === 'completed' && (
            <section className="drawer-section" data-testid="lan-share-section">
              <h3 className="drawer-section-title">{t('drawer.lanShare')}</h3>
              <p className="drawer-note">{t('drawer.lanShareHint')}</p>
              {d.lanPeerId && (
                <p className="drawer-note mt-1">
                  {t('drawer.lanFromPeer', { name: d.lanPeerName ?? '' })}
                </p>
              )}
              {lanShare ? (
                <div className="mt-2 flex items-start gap-3">
                  <img
                    src={lanShare.qrDataUrl}
                    alt={t('drawer.lanShareQrAlt')}
                    className="h-[120px] w-[120px] rounded-lg border border-[var(--border)] bg-white p-1"
                    data-testid="lan-share-qr"
                  />
                  <div className="min-w-0 flex-1 space-y-2">
                    <input
                      className="input w-full font-mono text-[11px]"
                      value={lanShare.url}
                      readOnly
                      aria-label={t('drawer.lanShareLink')}
                    />
                    <div className="flex flex-wrap gap-2">
                      <button className="btn btn-sm" onClick={() => void copyLanShare()}>
                        <IconCopy size={13} />
                        {lanShareCopied ? t('settings.copied') : t('settings.copy')}
                      </button>
                      <button
                        className="btn btn-ghost btn-sm"
                        disabled={lanShareBusy}
                        onClick={stopLanShare}
                      >
                        {t('drawer.lanShareStop')}
                      </button>
                    </div>
                    <p className="text-[12px] text-[var(--muted)] tabular-nums">
                      {t('drawer.lanShareExpires', {
                        time: formatTime(lanShare.expiresAt),
                        count: lanShare.downloadCount
                      })}
                    </p>
                  </div>
                </div>
              ) : lanShareActive ? (
                <div className="mt-2 space-y-2">
                  <p className="text-[12px] text-[var(--muted)] tabular-nums">
                    {t('drawer.lanShareExpires', {
                      time: formatTime(lanShareActive.expiresAt),
                      count: lanShareActive.downloadCount
                    })}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <button className="btn btn-sm" disabled={lanShareBusy} onClick={createLanShare}>
                      {t('drawer.lanShareNewLink')}
                    </button>
                    <button
                      className="btn btn-ghost btn-sm"
                      disabled={lanShareBusy}
                      onClick={stopLanShare}
                    >
                      {t('drawer.lanShareStop')}
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  className="btn btn-primary btn-sm mt-2"
                  data-testid="lan-share-create"
                  disabled={lanShareBusy || !settings?.lanSharingEnabled}
                  onClick={createLanShare}
                >
                  {t('drawer.lanShareCreate')}
                </button>
              )}
              {!settings?.lanSharingEnabled && (
                <p className="drawer-note mt-1">{t('drawer.lanShareNeedsSharing')}</p>
              )}
            </section>
          )}

          {showPublisher && (
            <section className="drawer-section" data-testid="publisher-section">
              <h3 className="drawer-section-title">
                <IconShield size={14} /> {t('drawer.publisher')}
              </h3>
              <p className="drawer-note">{t('drawer.publisherHint')}</p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                {d.publisherVerified === true && (
                  <span className="badge badge-publisher">
                    <IconShield size={11} /> {t('card.publisherVerified')}
                  </span>
                )}
                {d.publisherVerified === false && (
                  <span className="badge badge-mismatch">{t('card.publisherMismatch')}</span>
                )}
                {d.publisherVerified === null && (
                  <span className="badge">{t('drawer.publisherNotChecked')}</span>
                )}
                <button
                  className="btn btn-primary btn-sm"
                  data-testid="verify-publisher"
                  disabled={publisherBusy}
                  onClick={runPublisherVerify}
                >
                  <IconShield size={14} />
                  {publisherBusy ? t('drawer.verifying') : t('drawer.publisherReverify')}
                </button>
              </div>
              {d.publisherVerified === false && (
                <div className="drawer-error mt-2">{t('drawer.publisherMismatchNote')}</div>
              )}
              {publisherResult && publisherResult.outcome === 'no-digest' && (
                <div className="drawer-note mt-2">{t('drawer.publisherNoDigest')}</div>
              )}
              {publisherResult &&
                (publisherResult.outcome === 'fetch-failed' ||
                  publisherResult.outcome === 'read-failed') && (
                  <div className="drawer-error mt-2">{t('drawer.publisherFailed')}</div>
                )}
              {(publisherResult?.publisherSha256 ?? d.publisherSha256) && (
                <CopyRow
                  label={t('drawer.publisherSha')}
                  value={(publisherResult?.publisherSha256 ?? d.publisherSha256) as string}
                  mono
                />
              )}
            </section>
          )}

          {d.status === 'completed' && (
            <section className="drawer-section">
              <h3 className="drawer-section-title">
                <IconShield size={14} /> {t('drawer.checksum')}
              </h3>
              <p className="drawer-note">{t('drawer.checksumHint')}</p>
              <input
                className="input mt-2 w-full font-mono text-[12px]"
                placeholder={t('drawer.expectedHash')}
                value={expected}
                onChange={(e) => setExpected(e.target.value)}
                aria-label={t('drawer.expectedHash')}
              />
              <button
                className="btn btn-primary btn-sm mt-2"
                data-testid="verify-sha256"
                disabled={checksumBusy}
                onClick={runChecksum}
              >
                <IconShield size={14} />
                {checksumBusy ? t('drawer.verifying') : t('drawer.verify')}
              </button>
              {(checksum?.sha256 ?? d.sha256) && (
                <div className="drawer-sha" data-testid="sha256-result">
                  <CopyRow label="SHA-256" value={(checksum?.sha256 ?? d.sha256) as string} mono />
                  {checksum?.matches === true && (
                    <span className="badge badge-completed">{t('drawer.hashMatch')}</span>
                  )}
                  {checksum?.matches === false && (
                    <span className="badge badge-failed">{t('drawer.hashMismatch')}</span>
                  )}
                  {checksum && checksum.matches === null && (
                    <span className="badge badge-completed">{t('drawer.hashComputed')}</span>
                  )}
                </div>
              )}
              {checksum && !checksum.ok && (
                <div className="drawer-error">
                  {t(`drawer.checksumError.${checksum.error ?? 'read-failed'}`)}
                </div>
              )}
            </section>
          )}
        </div>
      </aside>
    </>
  )
}
