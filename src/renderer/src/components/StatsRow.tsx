import { useMemo } from 'react'
import { useStore, useT } from '../store'
import { formatBytes, formatSpeed } from '../util/format'

/**
 * v1.5: the four stat cards become one quiet status strip - today /
 * active / total speed / total size on a single line, so the task rows
 * own the screen (Ghost's calm chrome, DOVIRA's numbers).
 */
export default function StatsRow(): React.JSX.Element {
  const t = useT()
  const downloads = useStore((s) => s.downloads)
  const stats = useMemo(() => {
    const startOfToday = new Date()
    startOfToday.setHours(0, 0, 0, 0)
    const today = downloads.filter(
      (d) => d.status === 'completed' && (d.completedAt ?? 0) >= startOfToday.getTime()
    ).length
    const active = downloads.filter((d) => d.status === 'downloading').length
    const speed = downloads
      .filter((d) => d.status === 'downloading')
      .reduce((sum, d) => sum + d.speedBps, 0)
    const totalSize = downloads.reduce((sum, d) => sum + (d.totalBytes || d.doneBytes), 0)
    return { today, active, speed, totalSize }
  }, [downloads])

  return (
    <div className="status-strip" data-testid="status-strip">
      <span>
        <strong>{stats.today}</strong> {t('stats.today')}
      </span>
      <span className="status-strip-dot" />
      <span>
        <strong>{stats.active}</strong> {t('stats.active')}
      </span>
      <span className="status-strip-dot" />
      <span className="tabular-nums">
        <strong>{formatSpeed(stats.speed)}</strong> {t('stats.speed')}
      </span>
      <span className="status-strip-dot" />
      <span className="tabular-nums">
        <strong>{formatBytes(stats.totalSize)}</strong> {t('stats.totalSize')}
      </span>
    </div>
  )
}
