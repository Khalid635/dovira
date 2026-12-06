import { useMemo, useState } from 'react'
import { useStore, useT } from '../store'
import { formatBytes } from '../util/format'
import {
  buildTorrentTree,
  cyclePriority,
  nodeCheckState,
  selectedBytes,
  toggleIndexes,
  treeIndexes,
  videoFileIndexes,
  type TorrentTreeNode
} from '../util/torrentSelection'
import type { TorrentPriority } from '../../../main/types.ts'

/**
 * v1.7: the torrent file-selection dialog. When a magnet/.torrent is
 * added, DOVIRA fetches its metadata first and parks the row; this
 * dialog shows the file tree with per-file checkboxes, sizes, and
 * priorities (High files are fetched first, then the rest — aria2
 * has no per-file priority, so DOVIRA stages the selection). Confirm
 * starts the download; cancel removes the row. Shows the first
 * waiting torrent; resolving it reveals the next.
 */
export default function TorrentSelectionDialog(): React.JSX.Element | null {
  const downloads = useStore((s) => s.downloads)
  const pending = useMemo(
    () => downloads.filter((d) => d.torrentSelectionPending && !d.nameConflict),
    [downloads]
  )
  const d = pending[0]
  if (!d) return null
  // Keyed by id so local selection state resets per torrent.
  return <TorrentSelectionBody key={d.id} id={d.id} />
}

function TorrentSelectionBody({ id }: { id: string }): React.JSX.Element | null {
  const t = useT()
  const d = useStore((s) => s.downloads.find((x) => x.id === id))
  const confirmTorrentSelection = useStore((s) => s.confirmTorrentSelection)
  const cancelTorrentSelection = useStore((s) => s.cancelTorrentSelection)
  const [selected, setSelected] = useState<Set<number>>(() => new Set(d?.torrentSelected ?? []))
  const [priorities, setPriorities] = useState<Record<string, TorrentPriority>>(
    () => ({ ...(d?.torrentPriorities ?? {}) })
  )
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const files = d?.torrentFiles ?? []
  const tree = useMemo(() => buildTorrentTree(files), [files])
  const totalSelected = selectedBytes(files, selected)
  const totalAll = files.reduce((a, f) => a + f.length, 0)
  if (!d) return null

  const toggleNode = (node: TorrentTreeNode): void => {
    setSelected((prev) =>
      toggleIndexes(prev, treeIndexes(node), nodeCheckState(node, prev) !== 'all')
    )
  }

  const togglePriority = (index: number): void => {
    setPriorities((prev) => cyclePriority(prev, index))
  }

  const selectAll = (): void => setSelected(new Set(files.map((f) => f.index)))
  const selectNone = (): void => setSelected(new Set())
  const selectVideos = (): void => setSelected(new Set(videoFileIndexes(files)))

  const confirm = (): void => {
    setBusy(true)
    setError(null)
    void confirmTorrentSelection(id, [...selected], priorities)
      .then((res) => {
        if (!res.ok) setError(res.error ?? 'failed')
      })
      .finally(() => setBusy(false))
  }

  const cancel = (): void => {
    setBusy(true)
    void cancelTorrentSelection(id).finally(() => setBusy(false))
  }

  const renderNode = (node: TorrentTreeNode, depth: number): React.JSX.Element => {
    const state = nodeCheckState(node, selected)
    const isCollapsed = collapsed.has(node.path)
    return (
      <div key={node.path}>
        <div
          className="flex items-center gap-2 py-1"
          style={{ paddingLeft: `${depth * 18}px` }}
          data-testid={node.index ? `torrent-file-${node.index}` : undefined}
        >
          {node.children.length > 0 ? (
            <button
              type="button"
              className="icon-btn shrink-0"
              aria-label={isCollapsed ? t('torrent.expand') : t('torrent.collapse')}
              onClick={() =>
                setCollapsed((prev) => {
                  const next = new Set(prev)
                  if (next.has(node.path)) next.delete(node.path)
                  else next.add(node.path)
                  return next
                })
              }
            >
              {isCollapsed ? '▸' : '▾'}
            </button>
          ) : (
            <span className="w-6 shrink-0" />
          )}
          <input
            type="checkbox"
            checked={state === 'all'}
            ref={(el) => {
              if (el) el.indeterminate = state === 'some'
            }}
            onChange={() => toggleNode(node)}
            aria-label={node.name}
          />
          <span className="min-w-0 flex-1 truncate text-[13px]" title={node.path}>
            {node.name}
          </span>
          <span className="shrink-0 text-[12px] tabular-nums text-[var(--muted)]">
            {formatBytes(node.length)}
          </span>
          {node.index !== null && (
            <button
              type="button"
              className={`seg-tab shrink-0 ${priorities[String(node.index)] === 'high' ? 'seg-tab-active' : ''}`}
              onClick={() => togglePriority(node.index as number)}
              data-testid={`torrent-priority-${node.index}`}
              title={t('torrent.priorityHint')}
            >
              {priorities[String(node.index)] === 'high'
                ? t('torrent.priorityHigh')
                : t('torrent.priorityNormal')}
            </button>
          )}
        </div>
        {!isCollapsed && node.children.map((c) => renderNode(c, depth + 1))}
      </div>
    )
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/50 p-4 pt-[6vh]"
      data-testid="torrent-selection-dialog"
      role="dialog"
      aria-label={t('torrent.title')}
    >
      <div className="card w-full max-w-[640px] p-5 shadow-2xl">
        <div className="text-[16px] font-semibold leading-tight">{t('torrent.title')}</div>
        <p className="mt-1 truncate text-[13px] font-medium" title={d.title ?? d.filename}>
          {d.title ?? d.filename}
        </p>
        <p className="mt-1 text-[13px] text-[var(--muted)]">{t('torrent.body')}</p>

        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" className="btn btn-sm" onClick={selectAll} data-testid="torrent-select-all">
            {t('torrent.selectAll')}
          </button>
          <button type="button" className="btn btn-sm" onClick={selectNone} data-testid="torrent-select-none">
            {t('torrent.selectNone')}
          </button>
          <button type="button" className="btn btn-sm" onClick={selectVideos} data-testid="torrent-select-videos">
            {t('torrent.selectVideos')}
          </button>
        </div>

        <div className="mt-3 max-h-[46vh] overflow-y-auto rounded-lg border border-[var(--border)] p-2">
          {tree.children.map((n) => renderNode(n, 0))}
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[13px]">
          <span className="tabular-nums text-[var(--muted)]" data-testid="torrent-selected-size">
            {t('torrent.selectedSize', {
              selected: formatBytes(totalSelected),
              total: formatBytes(totalAll),
              n: selected.size,
              files: files.length
            })}
          </span>
          <span className="text-[12px] text-[var(--muted)]">{t('torrent.priorityHint')}</span>
        </div>
        {error && <p className="mt-2 text-[13px] text-[var(--warning)]">{t('torrent.failed')}</p>}

        <div className="mt-4 flex flex-wrap gap-2">
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={busy || selected.size === 0}
            onClick={confirm}
            data-testid="torrent-confirm"
          >
            {t('torrent.start')}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={busy}
            onClick={cancel}
            data-testid="torrent-cancel"
          >
            {t('torrent.cancelDownload')}
          </button>
        </div>
      </div>
    </div>
  )
}
