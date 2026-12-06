import { useMemo, useState } from 'react'
import { useStore, useT } from '../store'
import { formatBytes, formatTime } from '../util/format'

/**
 * v1.6: the name-conflict dialog. When a download's target path is
 * already taken (existing file or a live download's partial), the row
 * parks in the conflict queue and this dialog asks: overwrite, rename
 * (auto-suffix), or skip — per item, or apply the same choice to all
 * waiting conflicts. Overwrite is disabled while a live download owns
 * the path. The dialog shows the first waiting conflict; resolving it
 * reveals the next.
 */
export default function NameConflictDialog(): React.JSX.Element | null {
  const t = useT()
  // Filter outside the selector: a fresh array per call would loop
  // useSyncExternalStore into React #185 (see DownloadCard's note).
  const downloads = useStore((s) => s.downloads)
  const conflicts = useMemo(() => downloads.filter((d) => d.nameConflict), [downloads])
  const resolveNameConflict = useStore((s) => s.resolveNameConflict)
  const [applyAll, setApplyAll] = useState(false)
  const [busy, setBusy] = useState(false)
  const d = conflicts[0]
  if (!d) return null

  const choose = (choice: 'overwrite' | 'rename' | 'skip'): void => {
    setBusy(true)
    void resolveNameConflict(d.id, choice, applyAll).finally(() => setBusy(false))
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/50 p-4 pt-[10vh]"
      data-testid="name-conflict-dialog"
      role="dialog"
      aria-label={t('conflict.title')}
    >
      <div className="card w-full max-w-[480px] p-5 shadow-2xl">
        <div className="text-[16px] font-semibold leading-tight">{t('conflict.title')}</div>
        <p className="mt-2 text-[13px] text-[var(--muted)]">
          {t('conflict.body', { filename: d.filename })}
        </p>
        {d.conflictExistingSize !== null && (
          <p className="mt-1 text-[13px] text-[var(--muted)] tabular-nums">
            {t('conflict.existing', {
              size: formatBytes(d.conflictExistingSize),
              date: d.conflictExistingAt ? formatTime(d.conflictExistingAt) : ''
            })}
          </p>
        )}
        <p className="mt-1 break-all text-[12px] text-[var(--muted)]">{d.savePath}</p>
        {d.conflictOwnedLive && (
          <p className="mt-2 text-[13px] text-[var(--warning)]">{t('conflict.ownedLive')}</p>
        )}
        {conflicts.length > 1 && (
          <label className="selection-check mt-3">
            <input
              type="checkbox"
              checked={applyAll}
              onChange={(e) => setApplyAll(e.target.checked)}
              data-testid="conflict-apply-all"
            />
            {t('conflict.applyAll', { n: conflicts.length })}
          </label>
        )}
        <div className="mt-4 flex flex-wrap gap-2">
          <button
            className="btn btn-primary btn-sm"
            disabled={busy || d.conflictOwnedLive}
            onClick={() => choose('overwrite')}
            data-testid="conflict-overwrite"
          >
            {t('conflict.overwrite')}
          </button>
          <button
            className="btn btn-sm"
            disabled={busy}
            onClick={() => choose('rename')}
            data-testid="conflict-rename"
          >
            {t('conflict.rename')}
          </button>
          <button
            className="btn btn-sm"
            disabled={busy}
            onClick={() => choose('skip')}
            data-testid="conflict-skip"
          >
            {t('conflict.skip')}
          </button>
        </div>
      </div>
    </div>
  )
}
