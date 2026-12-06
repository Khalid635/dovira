import { useMemo } from 'react'
import { useStore, useT } from '../store'
import { formatBytes, formatSpeed, formatTaka } from '../util/format'

/**
 * v1.5: the four stat cards become one quiet status strip - today /
 * active / total speed / total size on a single line, so the task rows
 * own the screen (Ghost's calm chrome, DOVIRA's numbers).
 * v1.8: the strip also carries the data-budget meter + night-window
 * state when those are configured.
 */
export default function StatsRow(): React.JSX.Element {
  const t = useT()
  const downloads = useStore((s) => s.downloads)
  const budget = useStore((s) => s.budget)
  const settings = useStore((s) => s.settings)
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

  const showBudget = budget !== null && budget.budgetBytes > 0
  const budgetPct = showBudget
    ? Math.min(100, Math.round((budget.monthBytes / budget.budgetBytes) * 100))
    : 0
  const showNight = budget !== null && budget.nightEnabled
  const holdKey =
    budget?.holdReason === 'outside-window'
      ? 'stats.holdOutside'
      : budget?.holdReason === 'budget-exhausted'
        ? 'stats.holdBudget'
        : budget?.holdReason === 'night-cap'
          ? 'stats.holdNightCap'
          : null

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
      {showBudget && (
        <>
          <span className="status-strip-dot" />
          <span className="budget-meter tabular-nums" data-testid="budget-meter">
            <strong>
              {formatBytes(budget.monthBytes)} / {formatBytes(budget.budgetBytes)}
            </strong>{' '}
            {t('stats.budget')}
            <span className="budget-meter-track" aria-hidden="true">
              <span
                className={`budget-meter-fill ${
                  budgetPct >= 100
                    ? 'budget-meter-full'
                    : budgetPct >= 80
                      ? 'budget-meter-high'
                      : ''
                }`}
                style={{ width: `${budgetPct}%` }}
              />
            </span>
            {budget.monthCostTaka > 0 && <span>· {formatTaka(budget.monthCostTaka)}</span>}
          </span>
        </>
      )}
      {showNight && (
        <>
          <span className="status-strip-dot" />
          <span className="tabular-nums" data-testid="night-indicator">
            🌙{' '}
            {budget.inNightWindow
              ? t('stats.nightIn', {
                  used: formatBytes(budget.nightBytes),
                  cap: budget.nightCapBytes > 0 ? ` / ${formatBytes(budget.nightCapBytes)}` : ''
                })
              : t('stats.nightOut', {
                  start: settings?.nightWindowStart ?? '',
                  end: settings?.nightWindowEnd ?? ''
                })}
          </span>
        </>
      )}
      {holdKey && (
        <>
          <span className="status-strip-dot" />
          <span className="badge badge-budget" data-testid="budget-hold">
            {t(holdKey)}
          </span>
        </>
      )}
    </div>
  )
}
