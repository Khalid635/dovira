import { useMemo, type ComponentType } from 'react'
import logo from '../assets/logo.png'
import { useStore, useT } from '../store'
import type { DownloadCategory } from '../../../main/types'
import { CATEGORY_LIST, categoryCounts, type CategoryFilter } from '../util/categories'
import {
  IconAll,
  IconAudio,
  IconBell,
  IconBook,
  IconChat,
  IconClock,
  IconDisk,
  IconDownload,
  IconFile,
  IconGlobe,
  IconImage,
  IconLayers,
  IconMoon,
  IconSettings,
  IconSun,
  IconVideo,
  type IconProps
} from './icons'

const CATEGORY_ICONS: Record<DownloadCategory, ComponentType<IconProps>> = {
  Video: IconVideo,
  Music: IconAudio,
  Documents: IconFile,
  Archives: IconLayers,
  Programs: IconDisk,
  Images: IconImage,
  Others: IconDownload
}

/**
 * v1.5 sidebar: views on top (Downloads / History / Assistant /
 * Subscriptions / Site Grabber), then the category filter with live
 * counts. Status filtering moved to the toolbar's segmented control;
 * the kind filters it replaces are covered by categories now.
 */
export default function Sidebar(): React.JSX.Element {
  const t = useT()
  const downloads = useStore((s) => s.downloads)
  const view = useStore((s) => s.view)
  const categoryFilter = useStore((s) => s.categoryFilter)
  const appInfo = useStore((s) => s.appInfo)
  const setView = useStore((s) => s.setView)
  const setCategoryFilter = useStore((s) => s.setCategoryFilter)
  const openGrabber = useStore((s) => s.openGrabber)
  const settings = useStore((s) => s.settings)
  const updateSettings = useStore((s) => s.updateSettings)
  const subscriptions = useStore((s) => s.subscriptions)
  const pendingCount = subscriptions.reduce((n, s) => n + s.pending.length, 0)
  const counts = useMemo(() => categoryCounts(downloads), [downloads])
  const effectiveTheme = useMemo(() => {
    const theme = settings?.theme ?? 'light'
    return theme === 'system'
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
        ? 'dark'
        : 'light'
      : theme
  }, [settings?.theme])

  const countBadge = (n: number): React.JSX.Element => (
    <span className="sidebar-count rounded-full bg-[var(--sidebar-count-bg)] px-2 py-0.5 text-[11px] tabular-nums text-[var(--sidebar-muted)]">
      {n}
    </span>
  )

  const categoryItem = (
    key: CategoryFilter,
    label: string,
    Icon: ComponentType<IconProps>,
    n: number
  ): React.JSX.Element => (
    <button
      key={key}
      className={`nav-item ${view === 'home' && categoryFilter === key ? 'nav-item-active' : ''}`}
      onClick={() => {
        setView('home')
        setCategoryFilter(key)
      }}
    >
      <Icon size={15} />
      <span className="flex-1 text-left">{label}</span>
      {countBadge(n)}
    </button>
  )

  return (
    <aside className="sidebar flex w-[220px] shrink-0 flex-col border-r border-[var(--sidebar-border)] bg-[var(--sidebar-bg)]">
      <div className="flex items-center gap-2 px-4 pb-3 pt-4">
        <img src={logo} alt="DOVIRA" className="h-8 w-8 rounded-lg" />
        <div className="min-w-0">
          <div className="text-[16px] font-semibold leading-tight tracking-wide text-[var(--sidebar-text)]">
            DOVIRA
          </div>
          <div className="text-[11px] leading-tight text-[var(--sidebar-muted)]">
            v{appInfo?.version ?? '0.7.0'}
          </div>
          <div className="truncate text-[10px] leading-tight text-[var(--sidebar-muted)]">
            {t('app.tagline')}
          </div>
        </div>
      </div>

      <nav className="flex-1 space-y-0.5 overflow-y-auto px-2 py-2">
        <div className="sidebar-section">{t('sidebar.sectionViews')}</div>
        <button
          className={`nav-item ${view === 'home' ? 'nav-item-active' : ''}`}
          onClick={() => setView('home')}
        >
          <IconDownload size={15} />
          <span className="flex-1 text-left">{t('sidebar.downloads')}</span>
          {countBadge(downloads.length)}
        </button>
        <button
          className={`nav-item ${view === 'history' ? 'nav-item-active' : ''}`}
          onClick={() => setView('history')}
        >
          <IconClock size={15} />
          <span className="flex-1 text-left">{t('sidebar.history')}</span>
        </button>
        <button
          className={`nav-item ${view === 'assistant' ? 'nav-item-active' : ''}`}
          onClick={() => setView('assistant')}
        >
          <IconChat size={15} />
          <span className="flex-1 text-left">{t('sidebar.assistant')}</span>
        </button>
        <button
          className={`nav-item ${view === 'subscriptions' ? 'nav-item-active' : ''}`}
          onClick={() => setView('subscriptions')}
        >
          <IconBell size={15} />
          <span className="flex-1 text-left">{t('sidebar.subscriptions')}</span>
          {pendingCount > 0 && countBadge(pendingCount)}
        </button>
        <button className="nav-item" onClick={openGrabber}>
          <IconGlobe size={15} />
          <span className="flex-1 text-left">{t('grabber.title')}</span>
        </button>
        {/* v2.0: Study pack — rendered ONLY while Study mode is on,
            so the module leaves zero UI trace when off. */}
        {settings?.studyModeEnabled && (
          <button
            className={`nav-item ${view === 'study' ? 'nav-item-active' : ''}`}
            onClick={() => setView('study')}
            data-testid="sidebar-study"
          >
            <IconBook size={15} />
            <span className="flex-1 text-left">{t('study.title')}</span>
          </button>
        )}

        <div className="sidebar-section">{t('sidebar.sectionCategories')}</div>
        {categoryItem('all', t('category.all'), IconAll, downloads.length)}
        {CATEGORY_LIST.map((c) =>
          categoryItem(c, t(`category.${c}`), CATEGORY_ICONS[c], counts[c])
        )}
      </nav>

      <div className="flex items-center gap-1 border-t border-[var(--sidebar-border)] p-2">
        <button
          onClick={() => setView('settings')}
          className={`nav-item flex-1 ${view === 'settings' ? 'nav-item-active' : ''}`}
        >
          <IconSettings size={15} />
          <span className="flex-1 text-left">{t('sidebar.settings')}</span>
        </button>
        <button
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[9px] text-[var(--sidebar-text)] hover:bg-[var(--sidebar-hover-bg)] hover:text-[var(--sidebar-active-text)]"
          title={t('theme.toggle')}
          onClick={() =>
            void updateSettings({ theme: effectiveTheme === 'dark' ? 'light' : 'dark' })
          }
        >
          {effectiveTheme === 'dark' ? <IconSun size={16} /> : <IconMoon size={16} />}
        </button>
      </div>
    </aside>
  )
}
