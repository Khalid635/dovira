import type { DownloadInfo } from '../../../main/types'
import { bitfieldSegments, percentOf, percentSegments } from '../util/pieces'

/**
 * v1.5 signature element: the ~3px chunk-map progress line fused to the
 * card's bottom edge. aria2 rows render their real piece bitfield as
 * discrete segments; yt-dlp rows fall back to percent segments. Paused
 * collapses to one solid amber bar (the state reads at a glance, even
 * across the room); failed goes danger; an unknown-size download shimmers.
 */
export default function ChunkMap({
  d,
  buckets = 72,
  tall = false
}: {
  d: DownloadInfo
  buckets?: number
  tall?: boolean
}): React.JSX.Element {
  const pct = percentOf(d.doneBytes, d.totalBytes)
  const cls = `chunk-map ${tall ? 'chunk-map-tall' : ''}`

  if (d.status === 'paused') {
    return (
      <div className={cls} data-testid="chunk-map" role="progressbar" aria-valuenow={pct ?? 0}>
        <div className="chunk-map-solid chunk-map-paused" style={{ width: `${pct ?? 0}%` }} />
      </div>
    )
  }
  if (d.status === 'downloading' && pct === null) {
    return (
      <div className={cls} data-testid="chunk-map" role="progressbar">
        <div className="chunk-map-indeterminate" />
      </div>
    )
  }
  if (d.status === 'completed') {
    return (
      <div className={cls} data-testid="chunk-map" role="progressbar" aria-valuenow={100}>
        <div className="chunk-map-solid chunk-map-done" style={{ width: '100%' }} />
      </div>
    )
  }

  let segments = bitfieldSegments(d.pieceBitfield, d.numPieces, buckets)
  if (segments.length === 0) segments = percentSegments(pct, buckets)
  const failed = d.status === 'failed' || d.status === 'cancelled'
  return (
    <div
      className={`${cls} ${failed ? 'chunk-map-failed' : ''}`}
      data-testid="chunk-map"
      role="progressbar"
      aria-valuenow={pct ?? 0}
    >
      {segments.map((s, i) => (
        <span key={i} data-seg={s} className={`chunk-seg chunk-seg-${s}`} />
      ))}
    </div>
  )
}
