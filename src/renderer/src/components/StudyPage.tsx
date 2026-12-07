/**
 * v2.0 (Study pack) — the Study page. Rendered only while Study
 * mode is on (App guards the view; the sidebar entry does not
 * exist otherwise). Three tools: course downloads organized into
 * module folders, a transcript clip finder, and per-lecture
 * notes / Bangla translation / Anki export.
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useStore, useT } from '../store'
import type {
  CourseInfo,
  CoursePlan,
  StudyStatus,
  TranscriptMatch,
  TranscriptSearchResult
} from '../../../main/types'
import { IconBook, IconCheck, IconDownload, IconTrash } from './icons'

function clock(sec: number): string {
  const t = Math.max(0, Math.floor(sec))
  const h = Math.floor(t / 3600)
  const m = Math.floor((t % 3600) / 60)
  const s = t % 60
  const p = (n: number): string => String(n).padStart(2, '0')
  return h > 0 ? `${h}:${p(m)}:${p(s)}` : `${m}:${p(s)}`
}

export default function StudyPage(): React.JSX.Element {
  const t = useT()
  const downloads = useStore((s) => s.downloads)
  const settings = useStore((s) => s.settings)
  const showToast = useStore((s) => s.showToast)
  const setView = useStore((s) => s.setView)

  const [status, setStatus] = useState<StudyStatus | null>(null)
  const [courses, setCourses] = useState<CourseInfo[]>([])
  const [url, setUrl] = useState('')
  const [plan, setPlan] = useState<CoursePlan | null>(null)
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const [planning, setPlanning] = useState(false)
  const [adding, setAdding] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [openCourse, setOpenCourse] = useState<string | null>(null)
  const [notes, setNotes] = useState<{ title: string; markdown: string } | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)

  // Clip finder state.
  const [clipUrl, setClipUrl] = useState('')
  const [clipQuery, setClipQuery] = useState('')
  const [clipResult, setClipResult] = useState<TranscriptSearchResult | null>(null)
  const [clipBusy, setClipBusy] = useState(false)

  const refresh = useCallback(async (): Promise<void> => {
    const [st, list] = await Promise.all([
      window.dovira.studyStatus(),
      window.dovira.studyListCourses()
    ])
    setStatus(st)
    setCourses(list)
  }, [])

  useEffect(() => {
    let cancelled = false
    void (async (): Promise<void> => {
      const [st, list] = await Promise.all([
        window.dovira.studyStatus(),
        window.dovira.studyListCourses()
      ])
      if (cancelled) return
      setStatus(st)
      setCourses(list)
    })()
    const off = window.dovira.onStudyCourses(() => void refresh())
    return () => {
      cancelled = true
      off()
    }
  }, [refresh])

  // Course progress moves with downloads — refresh the list when
  // any course download changes state.
  const courseSignature = useMemo(
    () =>
      downloads
        .filter((d) => d.courseId)
        .map((d) => `${d.id}:${d.status}`)
        .join('|'),
    [downloads]
  )
  useEffect(() => {
    if (!courseSignature) return
    let cancelled = false
    void (async (): Promise<void> => {
      const list = await window.dovira.studyListCourses()
      if (!cancelled) setCourses(list)
    })()
    return () => {
      cancelled = true
    }
  }, [courseSignature])

  const handlePlan = async (): Promise<void> => {
    const trimmed = url.trim()
    if (!trimmed || planning) return
    setPlanning(true)
    setError(null)
    setPlan(null)
    try {
      const res = await window.dovira.studyPlanCourse(trimmed)
      if (res.ok && res.plan) {
        setPlan(res.plan)
        setSelected(new Set(res.plan.entries.map((e) => e.index)))
      } else {
        setError(res.error ?? 'unknown')
      }
    } finally {
      setPlanning(false)
    }
  }

  const handleAddCourse = async (): Promise<void> => {
    if (!plan || adding || selected.size === 0) return
    setAdding(true)
    try {
      const res = await window.dovira.studyAddCourse(
        plan.url,
        [...selected].sort((a, b) => a - b),
        { quality: settings?.studyQuality ?? '', subtitles: true }
      )
      if (res.ok) {
        showToast('toast.studyCourseAdded', { n: res.added ?? 0 })
        setPlan(null)
        setUrl('')
        await refresh()
        setView('home')
      } else {
        setError(res.error ?? 'unknown')
      }
    } finally {
      setAdding(false)
    }
  }

  const handleSearch = async (): Promise<void> => {
    if (!clipUrl.trim() || !clipQuery.trim() || clipBusy) return
    setClipBusy(true)
    setClipResult(null)
    try {
      const res = await window.dovira.studySearchTranscript(clipUrl.trim(), clipQuery.trim())
      setClipResult(res)
    } finally {
      setClipBusy(false)
    }
  }

  const handleClip = async (m: TranscriptMatch): Promise<void> => {
    setBusyId(`clip-${m.cueIndex}`)
    try {
      const res = await window.dovira.studyAddClip(clipUrl.trim(), m.start, m.end)
      if (res.ok) {
        showToast('toast.studyClipAdded')
        setView('home')
      } else {
        showToast('toast.studyFailed')
      }
    } finally {
      setBusyId(null)
    }
  }

  const handleNotes = async (id: string, title: string): Promise<void> => {
    setBusyId(id)
    try {
      const res = await window.dovira.studyReadNotes(id)
      if (res.ok && res.markdown) setNotes({ title, markdown: res.markdown })
      else showToast('toast.studyNoNotes')
    } finally {
      setBusyId(null)
    }
  }

  const handleTranslate = async (id: string): Promise<void> => {
    setBusyId(id)
    try {
      const res = await window.dovira.studyTranslate(id)
      if (res.ok) showToast('toast.studyTranslated', { filename: '', n: res.translated ?? 0 })
      else if (res.error === 'no-provider') showToast('toast.studyNoProvider')
      else if (res.error === 'already-bangla') showToast('toast.studyAlreadyBangla')
      else showToast('toast.studyFailed')
    } finally {
      setBusyId(null)
    }
  }

  const handleAnki = async (target: { courseId?: string; downloadId?: string }): Promise<void> => {
    setBusyId(target.courseId ?? target.downloadId ?? 'anki')
    try {
      const res = await window.dovira.studyExportAnki(target)
      if (res.ok && res.path) {
        showToast('toast.studyAnkiDone', { n: res.cards ?? 0 })
        void window.dovira.showPathInFolder(res.path)
      } else {
        showToast('toast.studyFailed')
      }
    } finally {
      setBusyId(null)
    }
  }

  const planGroups = useMemo(() => {
    if (!plan) return []
    const groups: { label: string; folder: string; entries: CoursePlan['entries'] }[] = []
    const byLabel = new Map<string, (typeof groups)[number]>()
    for (const e of plan.entries) {
      const key = e.moduleLabel ?? ''
      let g = byLabel.get(key)
      if (!g) {
        g = { label: key, folder: e.folder, entries: [] }
        byLabel.set(key, g)
        groups.push(g)
      }
      g.entries.push(e)
    }
    return groups
  }, [plan])

  return (
    <div className="mx-auto w-full max-w-[860px] space-y-6" data-testid="study-page">
      <div>
        <h1 className="flex items-center gap-2 text-[20px] font-semibold">
          <IconBook size={20} /> {t('study.title')}
        </h1>
        <p className="mt-1 text-[13px] text-[var(--muted)]">{t('study.subtitle')}</p>
      </div>

      {status && !status.translateReady && (
        <div className="card border border-[var(--border)] p-3 text-[13px]">
          <span className="font-medium">{t('study.translateOffTitle')}</span>{' '}
          <span className="text-[var(--muted)]">
            {status.translateBlocker ? t(status.translateBlocker) : ''}
          </span>
        </div>
      )}

      {/* ---- Add a course ---- */}
      <section className="card space-y-3 p-4">
        <h2 className="text-[14px] font-semibold">{t('study.addCourse')}</h2>
        <p className="text-[12px] text-[var(--muted)]">{t('study.addCourseHint')}</p>
        <div className="flex gap-2">
          <input
            className="input flex-1"
            data-testid="study-course-url"
            value={url}
            placeholder={t('study.courseUrlPlaceholder')}
            onChange={(e) => setUrl(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void handlePlan()
            }}
          />
          <button className="btn" onClick={() => void handlePlan()} disabled={planning}>
            {planning ? t('study.planning') : t('study.planCourse')}
          </button>
        </div>
        {error && (
          <p className="text-[13px] text-[var(--danger)]" data-testid="study-error">
            {error === 'study-off' || error === 'engine-missing' || error === 'empty-playlist'
              ? t(`study.error.${error}`)
              : t('study.error.unknown')}
          </p>
        )}
        {plan && (
          <div className="space-y-3" data-testid="study-plan">
            <div className="text-[13px]">
              <span className="font-medium">{plan.title}</span>{' '}
              <span className="text-[var(--muted)]">
                {t('study.planSummary', {
                  n: plan.entries.length,
                  m: plan.modules.filter((m) => m.label).length
                })}
              </span>
            </div>
            <div className="max-h-[320px] space-y-3 overflow-y-auto pr-1">
              {planGroups.map((g) => (
                <div key={g.label || 'root'}>
                  <div className="mb-1 text-[12px] font-semibold text-[var(--muted)]">
                    {g.folder || t('study.rootGroup')} · {g.entries.length}
                  </div>
                  {g.entries.map((e) => (
                    <label key={e.index} className="selection-check block py-0.5">
                      <input
                        type="checkbox"
                        checked={selected.has(e.index)}
                        onChange={(ev) => {
                          setSelected((prev) => {
                            const next = new Set(prev)
                            if (ev.target.checked) next.add(e.index)
                            else next.delete(e.index)
                            return next
                          })
                        }}
                      />
                      <span className="text-[13px]">
                        {e.index}. {e.title}
                        {e.duration ? (
                          <span className="text-[var(--muted)]"> · {clock(e.duration)}</span>
                        ) : null}
                      </span>
                    </label>
                  ))}
                </div>
              ))}
            </div>
            <div className="flex items-center gap-2">
              <button
                className="btn btn-primary"
                onClick={() => void handleAddCourse()}
                disabled={adding || selected.size === 0}
                data-testid="study-add-course-btn"
              >
                {adding
                  ? t('study.adding')
                  : t('study.addSelected', { n: selected.size })}
              </button>
              <span className="text-[12px] text-[var(--muted)]">{t('study.addCourseNote')}</span>
            </div>
          </div>
        )}
      </section>

      {/* ---- Courses ---- */}
      <section className="space-y-3">
        <h2 className="text-[14px] font-semibold">{t('study.myCourses')}</h2>
        {courses.length === 0 && (
          <p className="text-[13px] text-[var(--muted)]">{t('study.noCourses')}</p>
        )}
        {courses.map((c) => {
          const pct = c.total > 0 ? Math.round((c.completed / c.total) * 100) : 0
          const lectures = downloads
            .filter((d) => d.courseId === c.id)
            .sort((a, b) => (a.courseIndex ?? 0) - (b.courseIndex ?? 0))
          const open = openCourse === c.id
          return (
            <div key={c.id} className="card space-y-2 p-4" data-testid="study-course">
              <div className="flex items-start gap-2">
                <button
                  className="min-w-0 flex-1 text-left"
                  onClick={() => setOpenCourse(open ? null : c.id)}
                >
                  <div className="truncate text-[14px] font-medium">{c.title}</div>
                  <div className="text-[12px] text-[var(--muted)]">
                    {t('study.courseProgress', {
                      done: c.completed,
                      total: c.total,
                      pct
                    })}
                    {c.failed > 0 ? ` · ${t('study.courseFailed', { n: c.failed })}` : ''}
                    {c.missing > 0 ? ` · ${t('study.courseMissing', { n: c.missing })}` : ''}
                  </div>
                </button>
                <button
                  className="btn"
                  disabled={busyId === c.id}
                  onClick={() => {
                    setBusyId(c.id)
                    void window.dovira
                      .studyResumeCourse(c.id)
                      .then(() => refresh())
                      .finally(() => setBusyId(null))
                  }}
                >
                  {t('study.resumeCourse')}
                </button>
                <button
                  className="btn"
                  disabled={busyId === c.id || c.completed === 0}
                  onClick={() => void handleAnki({ courseId: c.id })}
                >
                  {t('study.exportAnki')}
                </button>
                <button
                  className="btn"
                  title={t('study.removeCourse')}
                  onClick={() => {
                    void window.dovira.studyRemoveCourse(c.id).then(() => refresh())
                  }}
                >
                  <IconTrash size={14} />
                </button>
              </div>
              <div className="h-1.5 overflow-hidden rounded bg-[var(--surface-2)]">
                <div
                  className="h-full bg-[var(--accent)] transition-all"
                  style={{ width: `${pct}%` }}
                />
              </div>
              <div className="flex flex-wrap gap-1.5">
                {c.modules.map((m) => (
                  <span
                    key={m.label || 'root'}
                    className="rounded-full bg-[var(--surface-2)] px-2 py-0.5 text-[11px] text-[var(--muted)]"
                  >
                    {m.label || t('study.rootGroup')}: {m.completed}/{m.total}
                  </span>
                ))}
              </div>
              {open && (
                <div className="space-y-1 border-t border-[var(--border)] pt-2">
                  {lectures.length === 0 && (
                    <p className="text-[12px] text-[var(--muted)]">{t('study.noLectures')}</p>
                  )}
                  {lectures.map((d) => (
                    <div key={d.id} className="flex items-center gap-2 text-[13px]">
                      <span className="w-8 shrink-0 text-right tabular-nums text-[var(--muted)]">
                        {d.courseIndex ?? ''}
                      </span>
                      <span className="min-w-0 flex-1 truncate">{d.title ?? d.filename}</span>
                      <span className="shrink-0 text-[11px] text-[var(--muted)]">
                        {t(d.status === 'fetching_info' ? 'status.fetchingInfo' : `status.${d.status}`)}
                      </span>
                      {d.status === 'completed' && (
                        <>
                          <button
                            className="btn btn-small"
                            disabled={busyId === d.id}
                            onClick={() => void handleNotes(d.id, d.title ?? d.filename)}
                          >
                            {t('study.viewNotes')}
                          </button>
                          <button
                            className="btn btn-small"
                            disabled={busyId === d.id}
                            onClick={() => void handleTranslate(d.id)}
                          >
                            {t('study.translateBn')}
                          </button>
                          <button
                            className="btn btn-small"
                            disabled={busyId === d.id}
                            onClick={() => void handleAnki({ downloadId: d.id })}
                          >
                            {t('study.exportAnki')}
                          </button>
                        </>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )
        })}
      </section>

      {/* ---- Clip finder ---- */}
      <section className="card space-y-3 p-4">
        <h2 className="text-[14px] font-semibold">{t('study.clipFinder')}</h2>
        <p className="text-[12px] text-[var(--muted)]">{t('study.clipFinderHint')}</p>
        <div className="flex flex-col gap-2">
          <input
            className="input"
            data-testid="study-clip-url"
            value={clipUrl}
            placeholder={t('study.clipUrlPlaceholder')}
            onChange={(e) => setClipUrl(e.target.value)}
          />
          <div className="flex gap-2">
            <input
              className="input flex-1"
              data-testid="study-clip-query"
              value={clipQuery}
              placeholder={t('study.clipQueryPlaceholder')}
              onChange={(e) => setClipQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleSearch()
              }}
            />
            <button className="btn" onClick={() => void handleSearch()} disabled={clipBusy}>
              {clipBusy ? t('study.searching') : t('study.searchTranscript')}
            </button>
          </div>
        </div>
        {clipResult && !clipResult.ok && (
          <p className="text-[13px] text-[var(--danger)]">
            {clipResult.error === 'no-transcript'
              ? t('study.noTranscript')
              : t('study.error.unknown')}
          </p>
        )}
        {clipResult?.ok && (
          <div className="space-y-2" data-testid="study-clip-results">
            <p className="text-[12px] text-[var(--muted)]">
              {t('study.clipFound', { n: clipResult.matches.length })}
              {clipResult.auto ? ` · ${t('study.autoCaptions')}` : ''}
            </p>
            {clipResult.matches.map((m) => (
              <div
                key={m.cueIndex}
                className="flex items-start gap-2 rounded border border-[var(--border)] p-2"
              >
                <span className="shrink-0 rounded bg-[var(--surface-2)] px-1.5 py-0.5 text-[11px] tabular-nums">
                  {clock(m.start)}
                </span>
                <div className="min-w-0 flex-1 text-[13px]">
                  {m.contextBefore && (
                    <span className="text-[var(--muted)]">{m.contextBefore} </span>
                  )}
                  <span className="font-medium">{m.text}</span>
                  {m.contextAfter && (
                    <span className="text-[var(--muted)]"> {m.contextAfter}</span>
                  )}
                </div>
                <button
                  className="btn btn-small shrink-0"
                  disabled={busyId === `clip-${m.cueIndex}`}
                  onClick={() => void handleClip(m)}
                >
                  <IconDownload size={13} /> {t('study.downloadClip')}
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* ---- Notes preview ---- */}
      {notes && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="card flex max-h-[85vh] w-full max-w-[720px] flex-col p-4">
            <div className="mb-2 flex items-center gap-2">
              <h3 className="min-w-0 flex-1 truncate text-[14px] font-semibold">{notes.title}</h3>
              <button className="btn" onClick={() => setNotes(null)}>
                <IconCheck size={14} /> {t('progress.close')}
              </button>
            </div>
            <pre className="min-h-0 flex-1 overflow-y-auto whitespace-pre-wrap text-[13px] leading-relaxed">
              {notes.markdown}
            </pre>
          </div>
        </div>
      )}
    </div>
  )
}
