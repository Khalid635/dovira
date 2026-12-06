import { useState } from 'react'
import { useStore, useT } from '../store'
import { batchCounts } from '../util/selection'
import { CATEGORY_LIST } from '../util/categories'
import type { DownloadCategory } from '../../../main/types'
import { IconClose, IconPause, IconPlay, IconRetry, IconTag, IconTrash } from './icons'

/**
 * v1.5: the batch command bar. Appears the moment a row is selected and
 * acts on the whole selection: pause / resume / retry / remove / move to
 * a category (optionally moving the files on disk too).
 */
export default function SelectionBar(): React.JSX.Element | null {
  const t = useT()
  const downloads = useStore((s) => s.downloads)
  const selection = useStore((s) => s.selection)
  const batchPause = useStore((s) => s.batchPause)
  const batchResume = useStore((s) => s.batchResume)
  const batchRetry = useStore((s) => s.batchRetry)
  const batchRemove = useStore((s) => s.batchRemove)
  const moveSelectedToCategory = useStore((s) => s.moveSelectedToCategory)
  const clearSelection = useStore((s) => s.clearSelection)
  const [category, setCategory] = useState<DownloadCategory>('Others')
  const [moveFile, setMoveFile] = useState(true)

  const counts = batchCounts(downloads, selection.selected)
  if (counts.total === 0) return null

  return (
    <div className="selection-bar" data-testid="selection-bar">
      <span className="selection-count">{t('selection.count', { n: counts.total })}</span>
      <button
        className="toolbar-btn"
        disabled={counts.pausable === 0}
        onClick={() => void batchPause()}
      >
        <IconPause size={14} /> {t('card.pause')}
      </button>
      <button
        className="toolbar-btn"
        disabled={counts.resumable === 0}
        onClick={() => void batchResume()}
      >
        <IconPlay size={14} /> {t('card.resume')}
      </button>
      <button
        className="toolbar-btn"
        disabled={counts.retryable === 0}
        onClick={() => void batchRetry()}
      >
        <IconRetry size={14} /> {t('card.retry')}
      </button>
      <span className="selection-sep" />
      <label className="selection-move">
        <IconTag size={14} />
        <select
          className="input selection-select"
          value={category}
          onChange={(e) => setCategory(e.target.value as DownloadCategory)}
          aria-label={t('selection.moveTo')}
        >
          {CATEGORY_LIST.map((c) => (
            <option key={c} value={c}>
              {t(`category.${c}`)}
            </option>
          ))}
        </select>
      </label>
      <label className="selection-check">
        <input type="checkbox" checked={moveFile} onChange={(e) => setMoveFile(e.target.checked)} />
        {t('selection.moveFile')}
      </label>
      <button
        className="btn btn-primary btn-sm"
        onClick={() => void moveSelectedToCategory(category, moveFile)}
      >
        {t('selection.move')}
      </button>
      <span className="selection-sep" />
      <button className="toolbar-btn" onClick={() => void batchRemove(false)}>
        <IconTrash size={14} /> {t('card.remove')}
      </button>
      <button
        className="toolbar-btn toolbar-btn-danger"
        onClick={() => {
          if (window.confirm(t('selection.confirmDeleteFiles', { n: counts.total }))) {
            void batchRemove(true)
          }
        }}
      >
        {t('selection.deleteFiles')}
      </button>
      <button className="icon-btn ml-auto" title={t('selection.clear')} onClick={clearSelection}>
        <IconClose size={15} />
      </button>
    </div>
  )
}
