/**
 * v2.0 (Study pack) — orchestration.
 *
 * Owns the course lifecycle (plan → add → progress → resume),
 * the post-download study work (subtitle sidecars, Bangla
 * translation, notes skeletons), transcript clip search, and
 * Anki export. Everything here is gated on Settings >
 * studyModeEnabled: with Study mode off, every entry point
 * refuses and the completion hook is a no-op — the module is
 * inert, exactly as promised to non-student users.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type {
  AddOptions,
  CourseInfo,
  CoursePlan,
  DownloadInfo,
  Settings,
  StudyStatus,
  ToastEvent,
  TranscriptCue,
  TranscriptSearchResult
} from '../types.ts'
import type { DoviraDb } from '../db.ts'
import type { YtDlpManager } from '../engines/ytdlp.ts'
import { YtDlpError } from '../engines/ytdlp.ts'
import { logMain } from '../logger.ts'
import { GEMINI_KEY_KEYS, loadSecret } from '../secretStore.ts'
import type { TokenCrypto, TokenStore } from '../tokenStore.ts'
import { askGemini } from '../smart/gemini.ts'
import { sanitizeFilename } from '../util/filename.ts'
import { planCourse } from './coursePlan.ts'
import { cuesToSrt, parseSubtitles } from './subtitles.ts'
import { askLocalModelLong, translateCues, type AskFn } from './translate.ts'
import { buildNotesMarkdown } from './notes.ts'
import { ankiTsv, buildAnkiCards, validateAnkiTsv, type AnkiCard } from './anki.ts'
import { clipRange, searchTranscript } from './clipSearch.ts'

/** The slice of QueueManager the Study pack needs (avoids a cycle). */
export interface StudyQueuePort {
  addWithOptions(opts: AddOptions): Promise<{ ok: boolean; id?: string; error?: string }>
  getDownload(id: string): DownloadInfo | null
}

export interface StudyManagerDeps {
  db: DoviraDb
  settings: TokenStore
  queue: StudyQueuePort
  ytdlp: YtDlpManager | null
  tokenCrypto: TokenCrypto | null
  toast: (t: ToastEvent) => void
  onCoursesChanged: () => void
}

interface CachedTranscript {
  cues: TranscriptCue[]
  lang: string
  auto: boolean
  title: string
  duration: number | null
  chapters: { start: number; end: number | null; title: string }[]
  at: number
}

const TRANSCRIPT_CACHE_MS = 10 * 60 * 1000

export class StudyManager {
  private deps: StudyManagerDeps
  private transcriptCache = new Map<string, CachedTranscript>()
  /** Downloads whose post-complete study work already ran. */
  private processed = new Set<string>()

  constructor(deps: StudyManagerDeps) {
    this.deps = deps
  }

  private settings(): Settings {
    return this.deps.settings.get()
  }

  enabled(): boolean {
    return this.settings().studyModeEnabled === true
  }

  // ---------------------------------------------------------------
  // Status / provider resolution
  // ---------------------------------------------------------------

  private geminiKey(): string {
    const s = this.settings()
    if (this.deps.tokenCrypto && s.geminiApiKeyEncrypted) {
      return loadSecret(this.deps.settings, this.deps.tokenCrypto, GEMINI_KEY_KEYS)
    }
    return s.geminiApiKey ?? ''
  }

  /**
   * Which translation provider would run right now. 'auto' prefers
   * the local model (nothing leaves the machine), then Gemini.
   */
  resolveProvider(): { provider: 'ollama' | 'gemini' | null; blocker: string | null } {
    const s = this.settings()
    const localReady = s.localModelEnabled && !!s.localModelEndpoint && !!s.localModelName
    const geminiReady = this.geminiKey().length > 0
    if (s.studyTranslateProvider === 'ollama') {
      return localReady
        ? { provider: 'ollama', blocker: null }
        : { provider: null, blocker: 'study.blockerNoLocalModel' }
    }
    if (s.studyTranslateProvider === 'gemini') {
      return geminiReady
        ? { provider: 'gemini', blocker: null }
        : { provider: null, blocker: 'study.blockerNoGeminiKey' }
    }
    if (localReady) return { provider: 'ollama', blocker: null }
    if (geminiReady) return { provider: 'gemini', blocker: null }
    return { provider: null, blocker: 'study.blockerNoProvider' }
  }

  private askFn(): AskFn | null {
    const { provider } = this.resolveProvider()
    const s = this.settings()
    if (provider === 'ollama') {
      const local = {
        enabled: s.localModelEnabled,
        provider: s.localModelProvider,
        endpoint: s.localModelEndpoint,
        model: s.localModelName
      }
      return (prompt) => askLocalModelLong(local, prompt)
    }
    if (provider === 'gemini') {
      const key = this.geminiKey()
      return (prompt) => askGemini(key, prompt, { maxOutputTokens: 4096, timeoutMs: 60_000 })
    }
    return null
  }

  status(): StudyStatus {
    const { provider, blocker } = this.resolveProvider()
    return {
      enabled: this.enabled(),
      translateReady: provider !== null,
      translateProvider: provider,
      translateBlocker: blocker,
      courseCount: this.deps.db.listCourses().length
    }
  }

  // ---------------------------------------------------------------
  // Courses
  // ---------------------------------------------------------------

  /** Fetch a playlist and return its course plan (preview only). */
  async planCourseFromUrl(
    url: string
  ): Promise<{ ok: boolean; plan?: CoursePlan; error?: string }> {
    if (!this.enabled()) return { ok: false, error: 'study-off' }
    if (!this.deps.ytdlp) return { ok: false, error: 'engine-missing' }
    try {
      const playlist = await this.deps.ytdlp.fetchPlaylist(url.trim())
      if (playlist.entries.length === 0) return { ok: false, error: 'empty-playlist' }
      return { ok: true, plan: planCourse(playlist) }
    } catch (err) {
      const code = err instanceof YtDlpError ? err.code : 'unknown'
      return { ok: false, error: code }
    }
  }

  private courseQuality(courseQuality: string): string {
    const s = this.settings()
    return courseQuality || s.studyQuality || s.defaultVideoQuality || '1080'
  }

  private entryOptions(
    course: { id: string; folder: string; quality: string; subtitles: boolean },
    entry: CoursePlan['entries'][number]
  ): AddOptions {
    const s = this.settings()
    const height = this.courseQuality(course.quality)
    const dir = join(
      s.downloadDir,
      course.folder,
      ...(entry.folder ? [entry.folder] : [])
    )
    const ext = s.videoContainer === 'mkv' ? '.mkv' : '.mp4'
    const filename = entry.filename.replace(/\.mp4$/i, ext)
    return {
      url: entry.url,
      kind: 'video',
      formatId: `${height}p`,
      formatString: `bv*[height<=${height}]+ba/b[height<=${height}]`,
      qualityLabel: `${height}p`,
      subtitles: course.subtitles,
      subLang: s.studySubtitleLang || 'en',
      embedThumbnail: false,
      embedMetadata: true,
      clipStart: null,
      clipEnd: null,
      // Sidecar .srt beside the video: translation + notes read it.
      subMode: 'file',
      autoSubs: true,
      thumbnailOnly: false,
      useArchive: false,
      savePath: join(dir, filename),
      filename,
      title: entry.title,
      thumbnailUrl: entry.thumbnail,
      applySmartName: false,
      skipDuplicateCheck: true,
      courseId: course.id,
      courseModule: entry.moduleLabel,
      courseIndex: entry.index
    }
  }

  /**
   * Add a course from a playlist URL. The plan is rebuilt in main
   * (the renderer's preview is display-only), optionally narrowed
   * to the entry indexes the user kept ticked.
   */
  async addCourseFromUrl(
    url: string,
    selectedIndexes?: number[] | null,
    opts?: { quality?: string; subtitles?: boolean }
  ): Promise<{ ok: boolean; courseId?: string; added?: number; error?: string }> {
    const planned = await this.planCourseFromUrl(url)
    if (!planned.ok || !planned.plan) return { ok: false, error: planned.error ?? 'unknown' }
    let plan = planned.plan
    if (selectedIndexes && selectedIndexes.length > 0) {
      const keep = new Set(selectedIndexes)
      plan = { ...plan, entries: plan.entries.filter((e) => keep.has(e.index)) }
      if (plan.entries.length === 0) return { ok: false, error: 'empty-selection' }
    }
    return this.addCourse(plan, opts)
  }

  /**
   * Persist a plan as a course and queue every entry. Re-adding
   * the same playlist URL resumes the existing course instead of
   * duplicating it.
   */
  async addCourse(
    plan: CoursePlan,
    opts?: { quality?: string; subtitles?: boolean }
  ): Promise<{ ok: boolean; courseId?: string; added?: number; error?: string }> {
    if (!this.enabled()) return { ok: false, error: 'study-off' }
    const existing = this.deps.db.findCourseByUrl(plan.url)
    const course = existing ?? {
      id: randomUUID(),
      url: plan.url,
      title: plan.title,
      uploader: plan.uploader,
      folder: plan.folder,
      quality: opts?.quality ?? '',
      subtitles: opts?.subtitles ?? true,
      entries: JSON.stringify(plan.entries),
      createdAt: Date.now()
    }
    if (!existing) {
      this.deps.db.insertCourse(course)
    } else {
      // Refresh the stored plan (playlists grow) but keep identity.
      this.deps.db.updateCourseEntries(course.id, JSON.stringify(plan.entries))
    }
    const added = await this.queueMissingEntries(course.id, plan)
    this.deps.onCoursesChanged()
    return { ok: true, courseId: course.id, added }
  }

  /** Queue plan entries that have no live/completed download yet. */
  private async queueMissingEntries(courseId: string, plan: CoursePlan): Promise<number> {
    const course = this.deps.db.getCourse(courseId)
    if (!course) return 0
    const existing = this.deps.db.listCourseDownloads(courseId)
    const covered = new Set(
      existing
        .filter((d) => d.status !== 'cancelled' && d.status !== 'failed')
        .map((d) => d.courseIndex)
    )
    let added = 0
    for (const entry of plan.entries) {
      if (covered.has(entry.index)) continue
      const res = await this.deps.queue.addWithOptions(
        this.entryOptions(
          { id: courseId, folder: course.folder, quality: course.quality, subtitles: course.subtitles },
          entry
        )
      )
      if (res.ok) added++
      else logMain('warn', `study: course entry ${entry.index} failed to queue: ${res.error}`)
    }
    return added
  }

  /** Re-queue missing/failed lectures of a saved course. */
  async resumeCourse(courseId: string): Promise<{ ok: boolean; added?: number; error?: string }> {
    if (!this.enabled()) return { ok: false, error: 'study-off' }
    const course = this.deps.db.getCourse(courseId)
    if (!course) return { ok: false, error: 'not-found' }
    let entries: CoursePlan['entries']
    try {
      entries = JSON.parse(course.entries) as CoursePlan['entries']
    } catch {
      return { ok: false, error: 'plan-corrupt' }
    }
    const plan: CoursePlan = {
      url: course.url,
      title: course.title,
      uploader: course.uploader,
      folder: course.folder,
      entries,
      modules: []
    }
    const added = await this.queueMissingEntries(courseId, plan)
    this.deps.onCoursesChanged()
    return { ok: true, added }
  }

  listCourses(): CourseInfo[] {
    return this.deps.db.listCourses().map((c) => this.courseInfo(c.id))
  }

  courseInfo(courseId: string): CourseInfo {
    const c = this.deps.db.getCourse(courseId)
    if (!c) throw new Error('course not found')
    let entries: CoursePlan['entries'] = []
    try {
      entries = JSON.parse(c.entries) as CoursePlan['entries']
    } catch {
      // Corrupt plan JSON reads as an empty course, never a crash.
    }
    const downloads = this.deps.db.listCourseDownloads(courseId)
    const byIndex = new Map(downloads.map((d) => [d.courseIndex, d]))
    const moduleMap = new Map<string, { label: string; total: number; completed: number }>()
    let completed = 0
    let downloading = 0
    let failed = 0
    let missing = 0
    for (const e of entries) {
      const label = e.moduleLabel ?? ''
      let m = moduleMap.get(label)
      if (!m) {
        m = { label, total: 0, completed: 0 }
        moduleMap.set(label, m)
      }
      m.total++
      const d = byIndex.get(e.index)
      if (!d || d.status === 'cancelled') missing++
      else if (d.status === 'completed') {
        completed++
        m.completed++
      } else if (d.status === 'failed') failed++
      else downloading++
    }
    return {
      id: c.id,
      url: c.url,
      title: c.title,
      uploader: c.uploader,
      folder: c.folder,
      quality: c.quality,
      subtitles: c.subtitles,
      createdAt: c.createdAt,
      total: entries.length,
      completed,
      downloading,
      failed,
      modules: [...moduleMap.values()],
      missing
    }
  }

  /** Remove a course record. Downloaded files stay unless asked. */
  removeCourse(courseId: string): { ok: boolean } {
    this.deps.db.deleteCourse(courseId)
    this.deps.onCoursesChanged()
    return { ok: true }
  }

  // ---------------------------------------------------------------
  // Transcripts + clip search
  // ---------------------------------------------------------------

  private async getTranscript(url: string): Promise<CachedTranscript | null> {
    const key = url.trim()
    const hit = this.transcriptCache.get(key)
    if (hit && Date.now() - hit.at < TRANSCRIPT_CACHE_MS) return hit
    if (!this.deps.ytdlp) return null
    const s = this.settings()
    const lang = s.studySubtitleLang || 'en'
    // Prefer an existing Bangla track when translating to Bangla:
    // no translation needed at all for those videos.
    let fetched = await this.deps.ytdlp.fetchTranscript(key, lang)
    if (!fetched && lang !== 'en') fetched = await this.deps.ytdlp.fetchTranscript(key, 'en')
    if (!fetched) return null
    const cues = parseSubtitles(fetched.text)
    if (cues.length === 0) return null
    let title = key
    let duration: number | null = null
    let chapters: CachedTranscript['chapters'] = []
    try {
      const info = await this.deps.ytdlp.fetchInfo(key)
      title = info.title
      duration = info.duration
      chapters = info.chapters
    } catch {
      // Title/chapters are enrichment; the transcript stands alone.
    }
    const out: CachedTranscript = {
      cues,
      lang: fetched.lang,
      auto: fetched.auto,
      title,
      duration,
      chapters,
      at: Date.now()
    }
    this.transcriptCache.set(key, out)
    return out
  }

  async searchTranscript(url: string, query: string): Promise<TranscriptSearchResult> {
    if (!this.enabled()) return { ok: false, error: 'study-off', matches: [] }
    if (!this.deps.ytdlp) return { ok: false, error: 'engine-missing', matches: [] }
    let t: CachedTranscript | null
    try {
      t = await this.getTranscript(url)
    } catch (err) {
      const code = err instanceof YtDlpError ? err.code : 'fetch-failed'
      return { ok: false, error: code, matches: [] }
    }
    if (!t) return { ok: false, error: 'no-transcript', matches: [] }
    return {
      ok: true,
      title: t.title,
      duration: t.duration,
      lang: t.lang,
      auto: t.auto,
      cueCount: t.cues.length,
      matches: searchTranscript(t.cues, query)
    }
  }

  /**
   * Download just the clip around a transcript match. Uses the
   * queue's normal clip path (yt-dlp --download-sections with
   * forced keyframes), so progress/resume behave like any video.
   */
  async addClip(
    url: string,
    matchStart: number,
    matchEnd: number
  ): Promise<{ ok: boolean; id?: string; error?: string }> {
    if (!this.enabled()) return { ok: false, error: 'study-off' }
    if (!this.deps.ytdlp) return { ok: false, error: 'engine-missing' }
    const s = this.settings()
    let t: CachedTranscript | null
    try {
      t = await this.getTranscript(url)
    } catch {
      return { ok: false, error: 'fetch-failed' }
    }
    const range = clipRange(
      { start: matchStart, end: matchEnd },
      s.studyClipPaddingSec,
      t?.duration ?? null
    )
    const height = this.courseQuality('')
    const title = t?.title ?? 'Clip'
    const stamp = `${range.start}s-${range.end}s`
    const filename = `${sanitizeFilename(title)} [${stamp}].${s.videoContainer === 'mkv' ? 'mkv' : 'mp4'}`
    const dir = join(s.downloadDir, 'Study clips')
    mkdirSync(dir, { recursive: true })
    const res = await this.deps.queue.addWithOptions({
      url: url.trim(),
      kind: 'video',
      formatId: `${height}p`,
      formatString: `bv*[height<=${height}]+ba/b[height<=${height}]`,
      qualityLabel: `${height}p`,
      subtitles: false,
      subLang: s.studySubtitleLang || 'en',
      embedThumbnail: false,
      embedMetadata: true,
      clipStart: String(range.start),
      clipEnd: String(range.end),
      subMode: 'embed',
      autoSubs: false,
      thumbnailOnly: false,
      useArchive: false,
      savePath: join(dir, filename),
      filename,
      title: `${title} [${stamp}]`,
      thumbnailUrl: null,
      applySmartName: false,
      // A clip intentionally reuses a lecture URL (often already
      // downloaded as a course video) with a different range/path.
      skipDuplicateCheck: true
    })
    return res.ok ? { ok: true, id: res.id } : { ok: false, error: res.error ?? 'unknown' }
  }

  // ---------------------------------------------------------------
  // Post-download study work
  // ---------------------------------------------------------------

  /** Queue completion hook — inert while Study mode is off. */
  onDownloadCompleted(d: DownloadInfo): void {
    if (!this.enabled()) return
    if (d.kind !== 'video') return
    if (this.processed.has(d.id)) return
    this.processed.add(d.id)
    void this.processCompleted(d).catch((err) => {
      logMain(
        'warn',
        `study: post-complete work failed for ${d.filename}: ${err instanceof Error ? err.message : String(err)}`
      )
    })
  }

  private subtitleSidecars(savePath: string): string[] {
    const dir = dirname(savePath)
    const stem = basename(savePath, extname(savePath))
    try {
      return readdirSync(dir)
        .filter((f) => f.startsWith(stem) && /\.(srt|vtt)$/i.test(f))
        .map((f) => join(dir, f))
    } catch {
      return []
    }
  }

  /**
   * The cues for a completed download: sidecar subtitle first
   * (already on disk), else a transcript fetch. Bangla sidecars
   * are reported so translation can skip them.
   */
  private async cuesForDownload(
    d: DownloadInfo
  ): Promise<{ cues: TranscriptCue[]; sourcePath: string | null; lang: string } | null> {
    const sidecars = this.subtitleSidecars(d.savePath)
    const s = this.settings()
    const prefer = (s.studySubtitleLang || 'en').toLowerCase()
    const pick =
      sidecars.find((f) => f.toLowerCase().includes(`.${prefer}.`)) ??
      sidecars.find((f) => !f.toLowerCase().includes('.bn.')) ??
      sidecars[0]
    if (pick) {
      try {
        const cues = parseSubtitles(readFileSync(pick, 'utf-8'))
        if (cues.length > 0) {
          const m = /\.([a-z]{2,3}(?:-[a-z0-9]+)?)\.(srt|vtt)$/i.exec(pick)
          return { cues, sourcePath: pick, lang: m ? m[1].toLowerCase() : prefer }
        }
      } catch {
        // Fall through to a transcript fetch.
      }
    }
    const t = await this.getTranscript(d.url).catch(() => null)
    if (!t) return null
    return { cues: t.cues, sourcePath: null, lang: t.lang }
  }

  private async processCompleted(d: DownloadInfo): Promise<void> {
    const s = this.settings()
    const got = await this.cuesForDownload(d)
    if (!got) {
      logMain('info', `study: no transcript for ${d.filename} — notes/translation skipped`)
      return
    }
    const stem = d.savePath.slice(0, d.savePath.length - extname(d.savePath).length)
    // Bangla translation: skip when the source already is Bangla.
    if (s.studyTranslateBn && !got.lang.startsWith('bn')) {
      await this.translateFor(d, got.cues, `${stem}.bn.srt`)
    }
    if (s.studyNotesEnabled) {
      const course = d.courseId ? this.deps.db.getCourse(d.courseId) : null
      let chapters: CachedTranscript['chapters'] = []
      let duration: number | null = null
      const cached = this.transcriptCache.get(d.url.trim())
      if (cached) {
        chapters = cached.chapters
        duration = cached.duration
      } else if (this.deps.ytdlp) {
        try {
          const info = await this.deps.ytdlp.fetchInfo(d.url)
          chapters = info.chapters
          duration = info.duration
        } catch {
          // Notes still generate from segments alone.
        }
      }
      const md = buildNotesMarkdown({
        title: d.title ?? d.filename,
        url: d.url,
        duration,
        courseTitle: course?.title ?? null,
        moduleLabel: d.courseModule,
        chapters,
        cues: got.cues,
        language: s.language
      })
      const notesPath = `${stem}.notes.md`
      writeFileSync(notesPath, md, 'utf-8')
      logMain('info', `study: notes written for ${d.filename}`)
    }
  }

  private async translateFor(
    d: DownloadInfo,
    cues: TranscriptCue[],
    outPath: string
  ): Promise<{ ok: boolean; translated: number; error?: string }> {
    const ask = this.askFn()
    if (!ask) {
      logMain('info', `study: translation skipped for ${d.filename} — no provider configured`)
      return { ok: false, translated: 0, error: 'no-provider' }
    }
    const result = await translateCues(cues, ask)
    if (result.translated === 0) {
      logMain('warn', `study: translation produced nothing for ${d.filename}`)
      return { ok: false, translated: 0, error: 'translation-failed' }
    }
    writeFileSync(outPath, cuesToSrt(result.cues), 'utf-8')
    logMain(
      'info',
      `study: Bangla subtitles for ${d.filename} (${result.translated}/${cues.length} cues)`
    )
    this.deps.toast({
      key: 'toast.studyTranslated',
      params: { filename: d.filename, n: result.translated }
    })
    return { ok: true, translated: result.translated }
  }

  /** Manual "translate now" for a completed download. */
  async translateDownload(
    id: string
  ): Promise<{ ok: boolean; translated?: number; error?: string }> {
    if (!this.enabled()) return { ok: false, error: 'study-off' }
    const d = this.deps.queue.getDownload(id)
    if (!d || d.status !== 'completed') return { ok: false, error: 'not-completed' }
    const got = await this.cuesForDownload(d)
    if (!got) return { ok: false, error: 'no-transcript' }
    if (got.lang.startsWith('bn')) return { ok: false, error: 'already-bangla' }
    const stem = d.savePath.slice(0, d.savePath.length - extname(d.savePath).length)
    const res = await this.translateFor(d, got.cues, `${stem}.bn.srt`)
    return res.ok ? { ok: true, translated: res.translated } : { ok: false, error: res.error }
  }

  /** Read a download's notes file (Study page preview). */
  readNotes(id: string): { ok: boolean; markdown?: string; path?: string; error?: string } {
    if (!this.enabled()) return { ok: false, error: 'study-off' }
    const d = this.deps.queue.getDownload(id)
    if (!d) return { ok: false, error: 'not-found' }
    const stem = d.savePath.slice(0, d.savePath.length - extname(d.savePath).length)
    const path = `${stem}.notes.md`
    if (!existsSync(path)) return { ok: false, error: 'no-notes' }
    try {
      return { ok: true, markdown: readFileSync(path, 'utf-8'), path }
    } catch {
      return { ok: false, error: 'read-failed' }
    }
  }

  // ---------------------------------------------------------------
  // Anki export
  // ---------------------------------------------------------------

  /**
   * Export an Anki TSV for one course (all completed lectures) or
   * one download. Written beside the course/video; returns the
   * path + validated card count.
   */
  async exportAnki(target: {
    courseId?: string
    downloadId?: string
  }): Promise<{ ok: boolean; path?: string; cards?: number; error?: string }> {
    if (!this.enabled()) return { ok: false, error: 'study-off' }
    const s = this.settings()
    if (!s.studyAnkiEnabled) return { ok: false, error: 'anki-off' }
    const cards: AnkiCard[] = []
    let deckName: string
    let outPath: string
    if (target.courseId) {
      const course = this.deps.db.getCourse(target.courseId)
      if (!course) return { ok: false, error: 'not-found' }
      deckName = course.title
      const done = this.deps.db
        .listCourseDownloads(course.id)
        .filter((d) => d.status === 'completed')
      for (const d of done) {
        cards.push(...(await this.cardsFor(d, course.title)))
      }
      outPath = join(s.downloadDir, course.folder, `${sanitizeFilename(course.title)} - Anki.tsv`)
    } else if (target.downloadId) {
      const d = this.deps.queue.getDownload(target.downloadId)
      if (!d || d.status !== 'completed') return { ok: false, error: 'not-completed' }
      deckName = d.title ?? d.filename
      cards.push(...(await this.cardsFor(d, null)))
      const stem = d.savePath.slice(0, d.savePath.length - extname(d.savePath).length)
      outPath = `${stem}.anki.tsv`
    } else {
      return { ok: false, error: 'invalid-target' }
    }
    if (cards.length === 0) return { ok: false, error: 'no-cards' }
    const tsv = ankiTsv(cards, deckName)
    const check = validateAnkiTsv(tsv)
    if (!check.ok) return { ok: false, error: `invalid-tsv: ${check.error}` }
    mkdirSync(dirname(outPath), { recursive: true })
    writeFileSync(outPath, tsv, 'utf-8')
    logMain('info', `study: Anki export ${check.cards} cards -> ${outPath}`)
    return { ok: true, path: outPath, cards: check.cards }
  }

  private async cardsFor(d: DownloadInfo, courseTitle: string | null): Promise<AnkiCard[]> {
    const got = await this.cuesForDownload(d)
    if (!got) return []
    let chapters: CachedTranscript['chapters'] = []
    const cached = this.transcriptCache.get(d.url.trim())
    if (cached) chapters = cached.chapters
    else if (this.deps.ytdlp) {
      try {
        chapters = (await this.deps.ytdlp.fetchInfo(d.url)).chapters
      } catch {
        chapters = []
      }
    }
    return buildAnkiCards({
      title: d.title ?? d.filename,
      url: d.url,
      courseTitle,
      moduleLabel: d.courseModule,
      chapters,
      cues: got.cues,
      language: this.settings().language
    })
  }
}
