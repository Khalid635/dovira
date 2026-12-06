import { useState } from 'react'
import type { DownloadInfo } from '../../../main/types'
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
import { errorActionKey } from '../util/errorActions'
import { speedGraphPolyline } from '../util/graph'
import { percentOf } from '../util/pieces'
import { categoryOf } from '../util/categories'
import ChunkMap from './ChunkMap'
import {
  IconAudio,
  IconCheck,
  IconChevronUp,
  IconClose,
  IconDownload,
  IconExternal,
  IconFolder,
  IconInfo,
  IconMagnet,
  IconPause,
  IconPin,
  IconPlay,
  IconRetry,
  IconShield,
  IconStop,
  IconTrash,
  IconVideo
} from './icons'
import PreviewPlayer from './PreviewPlayer'

// Stable empty speed history - the selector below MUST return the same
// reference when a download has no samples yet. `?? []` allocates a new
// array on every call, and useSyncExternalStore treats each one as a
// changed snapshot, forcing re-renders until React throws #185
// (maximum update depth) and unmounts the whole tree. That blanked the
// app the moment any download was added (found 2026-11-22).
const EMPTY_SPEED_SAMPLES: number[] = []

interface DownloadCardProps {
  d: DownloadInfo
  /** Rank in the start order (queued/paused only) - drives "Waiting #n". */
  queuePosition?: number
  selected: boolean
  onToggleSelect: (shiftKey: boolean) => void
  draggable?: boolean
  dragging?: boolean
  onDragStart?: () => void
  onDragEnd?: () => void
  onDropOn?: () => void
}

/**
 * v1.5 compact task row (~72px): selection checkbox, file icon/thumbnail,
 * two-line text (name + muted status sentence), percentage + sparkline
 * (DOVIRA's edge - kept), one accent primary action + ghost icon buttons,
 * and the chunk-map line fused to the bottom edge. Details live in the
 * drawer; the row stays one fixed height so the list can virtualize.
 */
export default function DownloadCard({
  d,
  queuePosition,
  selected,
  onToggleSelect,
  draggable = false,
  dragging = false,
  onDragStart,
  onDragEnd,
  onDropOn
}: DownloadCardProps): React.JSX.Element {
  const t = useT()
  const pause = useStore((s) => s.pause)
  const resume = useStore((s) => s.resume)
  const cancel = useStore((s) => s.cancel)
  const remove = useStore((s) => s.remove)
  const retry = useStore((s) => s.retry)
  const moveToTop = useStore((s) => s.moveToTop)
  const togglePin = useStore((s) => s.togglePin)
  const stopRecording = useStore((s) => s.stopRecording)
  const getPreviewUrl = useStore((s) => s.previewUrl)
  const openDetail = useStore((s) => s.openDetail)
  const settings = useStore((s) => s.settings)
  const [previewSrc, setPreviewSrc] = useState<string | null>(null)
  const samples = useStore((s) => s.speedHistory[d.id] ?? EMPTY_SPEED_SAMPLES)

  // A live-stream recording is a yt-dlp row whose state has liveRecord
  // set - it gets a Stop button (keep the file) and a REC badge.
  const isLiveRecord = (() => {
    try {
      return (JSON.parse(d.ytdlpState ?? '{}') as { liveRecord?: boolean }).liveRecord === true
    } catch {
      return false
    }
  })()
  const isTorrent =
    d.url.startsWith('magnet:') || d.url.toLowerCase().split('?')[0].endsWith('.torrent')
  const isPreviewable = d.status === 'completed' && (d.kind === 'video' || d.kind === 'audio')
  const effLimit = d.speedLimitKBps > 0 ? d.speedLimitKBps : (settings?.speedLimitKBps ?? 0)
  const pct = percentOf(d.doneBytes, d.totalBytes)
  // v1.8: estimated data cost (null = rate off). Local-route rows cost
  // nothing when the budget exemption is on — the badge says Local.
  const costBytes = d.totalBytes > 0 ? d.totalBytes : d.doneBytes
  const cost =
    d.isLocal && (settings?.localExemptFromBudget ?? true)
      ? null
      : dataCostTaka(costBytes, settings?.dataRatePerGb ?? 0)
  const costText = cost !== null && costBytes > 0 ? `≈${formatTaka(cost)}` : null

  const handleRemove = (): void => {
    void remove(d.id, window.confirm(t('card.confirmDeleteFile')))
  }

  const kindIcon = isTorrent ? (
    <IconMagnet size={18} />
  ) : d.kind === 'video' ? (
    <IconVideo size={18} />
  ) : d.kind === 'audio' ? (
    <IconAudio size={18} />
  ) : (
    <IconDownload size={18} />
  )

  // The muted second line: one status sentence per state.
  const meta = ((): string => {
    switch (d.status) {
      case 'downloading': {
        const parts = [formatSpeed(d.speedBps), `ETA ${formatEta(d.etaSeconds)}`]
        if (d.totalBytes > 0)
          parts.push(`${formatBytes(d.doneBytes)} / ${formatBytes(d.totalBytes)}`)
        else parts.push(`${formatBytes(d.doneBytes)} · ${t('status.unknownSize')}`)
        if (d.connections > 0) parts.push(t('card.connections', { n: d.connections }))
        if (costText) parts.push(costText)
        return parts.join(' · ')
      }
      case 'paused':
        // v1.8: budget-held rows say so (they auto-resume).
        if (d.budgetPaused)
          return d.totalBytes > 0
            ? `${t('card.budgetPaused')} · ${formatBytes(d.doneBytes)} / ${formatBytes(d.totalBytes)}`
            : t('card.budgetPaused')
        return d.totalBytes > 0
          ? `${t('status.paused')} · ${formatBytes(d.doneBytes)} / ${formatBytes(d.totalBytes)}`
          : t('status.paused')
      case 'queued':
        // v1.6: a conflicted row waits for the user's choice.
        if (d.nameConflict) return t('error.nameConflict')
        if (d.budgetPaused) return t('card.budgetPaused')
        return queuePosition ? t('status.waiting', { n: queuePosition }) : t('status.queued')
      case 'completed':
        return d.completedAt
          ? `${t('status.completed')} · ${formatBytes(d.totalBytes || d.doneBytes)} · ${formatTime(d.completedAt)}${costText ? ` · ${costText}` : ''}`
          : t('status.completed')
      case 'failed': {
        // v1.6: failure + the suggested next step, right on the card.
        const action = errorActionKey(d.errorCode)
        return action ? `${t(errorKey(d.errorCode))} · ${t(action)}` : t(errorKey(d.errorCode))
      }
      case 'cancelled':
        return t('status.cancelled')
      default:
        return t(`status.${d.status}`)
    }
  })()

  return (
    <div
      className={`dl-card ${selected ? 'dl-card-selected' : ''} ${dragging ? 'opacity-50' : ''}`}
      data-testid="download-card"
      data-download-id={d.id}
      draggable={draggable}
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = 'move'
        onDragStart?.()
      }}
      onDragEnd={onDragEnd}
      onDragOver={(e) => {
        if (draggable) {
          e.preventDefault()
          e.dataTransfer.dropEffect = 'move'
        }
      }}
      onDrop={(e) => {
        if (draggable) {
          e.preventDefault()
          e.stopPropagation()
          onDropOn?.()
        }
      }}
      onClick={() => openDetail(d.id)}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter') openDetail(d.id)
      }}
    >
      <label
        className="dl-check"
        onClick={(e) => e.stopPropagation()}
        title={t('selection.select')}
      >
        <input
          type="checkbox"
          data-testid="select-checkbox"
          checked={selected}
          onChange={(e) => onToggleSelect((e.nativeEvent as MouseEvent).shiftKey)}
          aria-label={t('selection.select')}
        />
      </label>

      <div className="relative h-10 w-10 shrink-0 overflow-hidden rounded-lg bg-[var(--surface-2)]">
        <div className="flex h-full w-full items-center justify-center text-[var(--accent)]">
          {kindIcon}
        </div>
        {d.thumbnailUrl && (
          <img
            src={d.thumbnailUrl}
            alt=""
            className="thumb absolute inset-0 h-full w-full"
            onError={(e) => {
              ;(e.target as HTMLImageElement).style.display = 'none'
            }}
          />
        )}
      </div>

      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-[14px] font-medium" title={d.filename}>
            {d.filename}
          </span>
          {d.pinned && (
            <span className="badge badge-pinned" title={t('card.pinned')}>
              <IconPin size={11} />
            </span>
          )}
          {isLiveRecord && (d.status === 'downloading' || d.status === 'processing') && (
            <span className="badge badge-rec">● {t('card.recording')}</span>
          )}
          {d.status === 'downloading' && effLimit > 0 && (
            <span className="badge badge-downloading">{t('status.limited')}</span>
          )}
          {d.sha256 && (
            <span className="badge badge-completed" title={t('card.verified')}>
              <IconShield size={11} />
            </span>
          )}
          {d.isLocal && (
            <span className="badge badge-local" title={t('card.localHint')}>
              {t('card.local')}
            </span>
          )}
          {d.lanPeerId && (
            <span
              className="badge badge-local"
              title={t('card.lanHint', { name: d.lanPeerName ?? '' })}
              data-testid="card-lan-badge"
            >
              {t('card.lan')}
            </span>
          )}
          {d.publisherVerified === true && (
            <span className="badge badge-publisher" title={t('card.publisherVerifiedHint')}>
              <IconShield size={11} /> {t('card.publisherVerified')}
            </span>
          )}
          {d.publisherVerified === false && (
            <span className="badge badge-mismatch" title={t('card.publisherMismatchHint')}>
              {t('card.publisherMismatch')}
            </span>
          )}
          {d.budgetPaused && (
            <span className="badge badge-budget" title={t('card.budgetPausedHint')}>
              {t('card.budgetPaused')}
            </span>
          )}
        </div>
        <div
          className={`mt-0.5 truncate text-[12px] tabular-nums ${
            d.status === 'failed'
              ? 'text-[var(--danger)]'
              : d.nameConflict
                ? 'text-[var(--warning)]'
                : 'text-[var(--muted)]'
          }`}
          title={meta}
        >
          {meta}
        </div>
      </div>

      <div className="dl-pct">
        {d.status === 'downloading' && samples.length > 1 && (
          <svg
            width="56"
            height="18"
            viewBox="0 0 56 18"
            preserveAspectRatio="none"
            role="img"
            aria-label={t('card.speedGraph')}
            className="dl-spark"
          >
            <polyline
              points={speedGraphPolyline(samples, 56, 18)}
              fill="none"
              stroke="var(--accent)"
              strokeWidth="1.5"
              vectorEffect="non-scaling-stroke"
            />
          </svg>
        )}
        <span className="tabular-nums">
          {d.status === 'completed' ? (
            <span className="inline-flex items-center gap-1 text-[var(--success)]">
              <IconCheck size={14} /> 100%
            </span>
          ) : pct === null ? (
            '—'
          ) : (
            `${Math.floor(pct)}%`
          )}
        </span>
        <span className="dl-category">{t(`category.${categoryOf(d)}`)}</span>
      </div>

      <div className="flex shrink-0 items-center gap-1" onClick={(e) => e.stopPropagation()}>
        {d.status === 'downloading' &&
          (isLiveRecord ? (
            <button
              className="icon-btn icon-btn-danger"
              title={t('card.stopRecording')}
              onClick={() => void stopRecording(d.id)}
            >
              <IconStop size={15} />
            </button>
          ) : (
            <button className="icon-btn" title={t('card.pause')} onClick={() => void pause(d.id)}>
              <IconPause size={15} />
            </button>
          ))}
        {d.status === 'processing' && isLiveRecord && (
          <button
            className="icon-btn icon-btn-danger"
            title={t('card.stopRecording')}
            onClick={() => void stopRecording(d.id)}
          >
            <IconStop size={15} />
          </button>
        )}
        {d.status === 'paused' && (
          <button
            className="icon-btn icon-btn-primary"
            title={t('card.resume')}
            onClick={() => void resume(d.id)}
          >
            <IconPlay size={15} />
          </button>
        )}
        {(d.status === 'failed' || d.status === 'cancelled') && (
          <button
            className="icon-btn icon-btn-primary"
            title={t('card.retry')}
            onClick={() => void retry(d.id)}
          >
            <IconRetry size={15} />
          </button>
        )}
        {d.status === 'completed' && isPreviewable && (
          <button
            className="icon-btn icon-btn-primary"
            title={t('preview.title')}
            onClick={() => {
              void getPreviewUrl(d.id).then((url) => {
                if (url) setPreviewSrc(url)
              })
            }}
          >
            <IconPlay size={15} />
          </button>
        )}
        {(d.status === 'paused' || d.status === 'queued') && (
          <>
            <button
              className={`icon-btn ${d.pinned ? 'icon-btn-accent' : ''}`}
              title={d.pinned ? t('card.unpin') : t('card.pin')}
              onClick={() => void togglePin(d.id)}
            >
              <IconPin size={15} />
            </button>
            {queuePosition !== undefined && queuePosition > 1 && (
              <button
                className="icon-btn"
                title={t('card.moveToTop')}
                onClick={() => void moveToTop(d.id)}
              >
                <IconChevronUp size={15} />
              </button>
            )}
          </>
        )}
        {d.status === 'completed' && (
          <>
            <button
              className="icon-btn"
              title={t('card.open')}
              onClick={() => void window.dovira.openFile(d.id)}
            >
              <IconExternal size={15} />
            </button>
            <button
              className="icon-btn"
              title={t('card.showInFolder')}
              onClick={() => void window.dovira.showInFolder(d.id)}
            >
              <IconFolder size={15} />
            </button>
          </>
        )}
        <button
          className="icon-btn"
          data-testid="details-button"
          title={t('card.details')}
          onClick={() => openDetail(d.id)}
        >
          <IconInfo size={15} />
        </button>
        {(d.status === 'downloading' || d.status === 'paused' || d.status === 'queued') && (
          <button className="icon-btn" title={t('card.cancel')} onClick={() => void cancel(d.id)}>
            <IconClose size={15} />
          </button>
        )}
        {(d.status === 'failed' || d.status === 'completed' || d.status === 'cancelled') && (
          <button
            className="icon-btn icon-btn-danger"
            title={t('card.remove')}
            onClick={handleRemove}
          >
            <IconTrash size={15} />
          </button>
        )}
      </div>

      <ChunkMap d={d} />

      {previewSrc && (
        <PreviewPlayer
          src={previewSrc}
          kind={d.kind}
          title={d.title ?? d.filename}
          onClose={() => setPreviewSrc(null)}
        />
      )}
    </div>
  )
}
