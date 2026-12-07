import { useEffect, useMemo, useState } from 'react'
import type { LanOffer } from '../../../main/types'
import type {
  AddOptions,
  BatchRule,
  DownloadCategory,
  PlainFileInfo,
  RuleVerdict,
  TranscriptMatch,
  VideoInfo
} from '../../../main/types'
import type { RuleItem } from '../../../main/smart/batchRules'
import { useStore, useT } from '../store'
import { formatBytes, formatEta } from '../util/format'
import { buildMediaOptions } from '../util/quickAdd'
import { pickSubtitles } from '../util/autoPick'
import { IconAlert, IconClose, IconFolder } from './icons'
import { CATEGORY_LIST, folderForCategory, guessCategory } from '../util/categories'

// Playlist/batch quality choices (no format list there). The single-video
// rows below are built from the formats' ACTUAL heights instead (v1.6:
// a fixed ladder hid 1440p tiers and mislabeled ultrawide 2560x1080).
const HEIGHTS = [2160, 1440, 1080, 720, 480, 360]

/** "1080p" for 16:9-ish, "3440×1440" when the aspect is not 16:9. */
function qualityLabelFor(height: number, width: number | null): string {
  if (width && height > 0 && Math.abs(width / height - 16 / 9) > 0.06) {
    return `${width}×${height}`
  }
  return `${height}p`
}
const BITRATES = ['320', '192', '128']
const SUB_LANGS = ['en', 'bn', 'es', 'fr', 'de', 'hi', 'ja']

function sanitizeName(name: string): string {
  // Strip Windows-illegal filename chars + control chars (no regex with
  // control escapes — eslint no-control-regex).
  const cleaned = name
    .split('')
    .filter((c) => {
      const n = c.charCodeAt(0)
      return n >= 32 && !'<>:"/\\|?*'.includes(c)
    })
    .join('')
    .trim()
  return (cleaned || 'download').slice(0, 120)
}

function errorKey(code: string | null): string {
  switch (code) {
    case 'unavailable':
      return 'error.unavailable'
    case 'login-required':
      return 'error.loginRequired'
    case 'unsupported':
      return 'error.unsupported'
    case 'drm':
      return 'error.drm'
    case 'forbidden':
      return 'error.forbidden'
    case 'not-found':
      return 'error.not-found'
    case 'invalid-url':
      return 'error.invalid-url'
    case 'bare-origin':
      return 'error.bareOrigin'
    case 'no-space':
      return 'error.no-space'
    case 'engine-missing':
      return 'error.engine-missing'
    case 'network':
      return 'error.network'
    case 'bridge':
      return 'error.bridge'
    case 'already-downloaded':
      return 'error.alreadyDownloaded'
    case 'duplicate':
      return 'error.duplicate'
    case 'timeout':
      // error.infoTimeout exists since Phase 2 but was never mapped — a
      // timed-out info fetch used to fall through to error.unknown.
      return 'error.infoTimeout'
    default:
      return 'error.unknown'
  }
}

/** Phase 4: "HH:MM:SS", "MM:SS" or plain seconds → seconds, else null. */
function parseClipTime(s: string): number | null {
  const t = s.trim()
  if (!t) return null
  if (/^\d+$/.test(t)) return Number(t)
  const parts = t.split(':').map(Number)
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return null
  if (parts.length === 2) return parts[0] * 60 + parts[1]
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2]
  return null
}

/**
 * v1.8: size estimate for a media item at a height cap — the video
 * format at/below the cap plus the best audio-only format (or a
 * combined format's size alone). Null when yt-dlp gave no sizes; the
 * AI rule then honestly cannot judge size for that item.
 */
function estimateFormatsSize(
  formats: { height: number | null; filesize: number | null; combined: boolean }[],
  heightCap: number
): number | null {
  const sized = formats.filter((f) => typeof f.filesize === 'number' && f.filesize > 0)
  if (sized.length === 0) return null
  const combined = sized
    .filter((f) => f.combined && (f.height === null || f.height <= heightCap))
    .sort((a, b) => (b.filesize ?? 0) - (a.filesize ?? 0))[0]
  if (combined) return combined.filesize
  const video = sized
    .filter((f) => f.height !== null && f.height <= heightCap)
    .sort((a, b) => (b.height ?? 0) - (a.height ?? 0) || (b.filesize ?? 0) - (a.filesize ?? 0))[0]
  const audio = sized
    .filter((f) => f.height === null)
    .sort((a, b) => (b.filesize ?? 0) - (a.filesize ?? 0))[0]
  if (!video && !audio) return null
  return (video?.filesize ?? 0) + (audio?.filesize ?? 0)
}

/** Phase 4: one batch line after "Check links". v1.5: draft-card fields. */
interface BatchLine {
  url: string
  status: 'pending' | 'checking' | 'ready' | 'failed'
  title?: string
  kind?: 'video' | 'audio' | 'file'
  info?: VideoInfo
  plainFile?: PlainFileInfo
  error?: string
  /** v1.5 draft card: include this line when starting the batch. */
  selected: boolean
  /** v1.5 draft card: category (routes the folder + the persisted tag). */
  category: DownloadCategory
  sizeBytes?: number | null
  /** v1.8: AI-rule exclusion reasons (i18n keys) when a rule unticked it. */
  ruleReasons?: string[]
}

export default function AddDownloadDialog(): React.JSX.Element {
  const t = useT()
  const dialogOpen = useStore((s) => s.dialogOpen)
  const dialogUrl = useStore((s) => s.dialogUrl)
  const dialogLoading = useStore((s) => s.dialogLoading)
  const dialogInfo = useStore((s) => s.dialogInfo)
  const dialogPlainFile = useStore((s) => s.dialogPlainFile)
  const dialogUnwrappedFrom = useStore((s) => s.dialogUnwrappedFrom)
  const dialogError = useStore((s) => s.dialogError)
  const dialogErrorDetail = useStore((s) => s.dialogErrorDetail)
  const settings = useStore((s) => s.settings)
  const dialogPlaylist = useStore((s) => s.dialogPlaylist)
  const dialogTorrent = useStore((s) => s.dialogTorrent)
  const closeDialog = useStore((s) => s.closeDialog)
  const fetchInfo = useStore((s) => s.fetchInfo)
  const addWithOptions = useStore((s) => s.addWithOptions)
  const addPlaylist = useStore((s) => s.addPlaylist)
  const addThumbnailOnly = useStore((s) => s.addThumbnailOnly)
  const importBatchFile = useStore((s) => s.importBatchFile)
  const refresh = useStore((s) => s.refresh)
  const showToast = useStore((s) => s.showToast)

  const [url, setUrl] = useState(dialogUrl)
  const [tab, setTab] = useState<'video' | 'audio'>('video')
  const [heightOverride, setHeightOverride] = useState<number | null>(null)
  const [bitrate, setBitrate] = useState('320')
  const [subtitles, setSubtitles] = useState(false)
  const [subLang, setSubLang] = useState('en')
  const [embedThumbnail, setEmbedThumbnail] = useState(false)
  const [saveDir, setSaveDir] = useState('')
  const [busy, setBusy] = useState(false)
  // v1.9: LAN hostel cache — a paired peer may already hold this file.
  // The offer is keyed to its lookup target so a stale result never shows.
  const [lanResult, setLanResult] = useState<{ key: string; offer: LanOffer } | null>(null)
  const [useLan, setUseLan] = useState(true)
  const lanKey = dialogPlainFile ? `${dialogPlainFile.filename}|${dialogUrl || url}` : ''
  const lanOffer = lanResult && lanResult.key === lanKey ? lanResult.offer : null
  useEffect(() => {
    if (!dialogPlainFile || !settings?.lanSharingEnabled) return
    let cancelled = false
    const key = lanKey
    void window.dovira
      .lanLookup(dialogUrl || url)
      .then((offer) => {
        if (!cancelled && offer) {
          setLanResult({ key, offer })
          setUseLan(true)
        }
      })
      .catch(() => {
        // Lookup is advisory — the internet path always works.
      })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dialogPlainFile?.filename, settings?.lanSharingEnabled])
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [submitDetail, setSubmitDetail] = useState<string | null>(null)
  // Phase 4: Single | Batch mode, clip, metadata, subtitle mode, thumbnail-only.
  const [mode, setMode] = useState<'single' | 'batch'>('single')
  const [clipEnabled, setClipEnabled] = useState(false)
  const [clipStart, setClipStart] = useState('')
  const [clipEnd, setClipEnd] = useState('')
  // v2.0: Study-pack transcript clip search (rendered only while
  // Study mode is on — the dialog is otherwise unchanged).
  const [studyQuery, setStudyQuery] = useState('')
  const [studyMatches, setStudyMatches] = useState<TranscriptMatch[]>([])
  const [studySearchBusy, setStudySearchBusy] = useState(false)
  const [studySearchError, setStudySearchError] = useState<string | null>(null)
  const [embedMetadata, setEmbedMetadata] = useState(false)
  const [subMode, setSubMode] = useState<'embed' | 'file' | 'both'>('embed')
  const [autoSubs, setAutoSubs] = useState(false)
  const [thumbnailOnly, setThumbnailOnly] = useState(false)
  // Phase 4: playlist selection (all selected by default).
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  // Cobalt-inspired multi-media picker (all selected by default).
  const [selectedMediaIds, setSelectedMediaIds] = useState<Set<string>>(new Set())
  const [prevMediaUrl, setPrevMediaUrl] = useState('')
  const [prevPlaylistUrl, setPrevPlaylistUrl] = useState('')
  // Phase 4: batch mode.
  const [batchText, setBatchText] = useState('')
  const [batchLines, setBatchLines] = useState<BatchLine[]>([])
  const [batchChecking, setBatchChecking] = useState(false)
  // v1.8: AI batch rules (natural-language selection for batch/playlist).
  const [ruleText, setRuleText] = useState('')
  const [ruleBusy, setRuleBusy] = useState(false)
  const [appliedRule, setAppliedRule] = useState<BatchRule | null>(null)
  const [ruleVerdicts, setRuleVerdicts] = useState<Record<string, RuleVerdict>>({})
  // Phase 7 (v1.0): Smart features — organizer folder, smart name, duplicate panel.
  const [smartName, setSmartName] = useState<string | null>(null)
  const [useSmartName, setUseSmartName] = useState(true)
  const [duplicate, setDuplicate] = useState<{
    duplicate: boolean
    kind?: 'url' | 'remote' | 'file'
    existingId?: string
    existingName?: string
    existingSize?: number | null
    existingCompletedAt?: number | null
  } | null>(null)
  const [duplicateBypass, setDuplicateBypass] = useState(false)
  const [saveDirTouched, setSaveDirTouched] = useState(false)
  // Next-level: live-stream recording + auto-subtitle pre-check guard.
  const [recordLive, setRecordLive] = useState(false)
  const [autoSubsApplied, setAutoSubsApplied] = useState(false)
  const [autoSubPicked, setAutoSubPicked] = useState(false)

  // Reset local state when a (new) dialog opens — the React-endorsed
  // "adjust state during render" pattern, not a setState-in-effect.
  const [prevDialog, setPrevDialog] = useState({ open: false, url: '' })
  if (dialogOpen && (prevDialog.url !== dialogUrl || !prevDialog.open)) {
    setPrevDialog({ open: true, url: dialogUrl })
    setUrl(dialogUrl)
    setTab('video')
    setHeightOverride(null)
    setSubtitles(false)
    setSubLang(settings?.subtitleLang ?? 'en')
    setEmbedThumbnail(false)
    setSaveDir(settings?.downloadDir ?? '')
    setBusy(false)
    setSubmitError(null)
    setSubmitDetail(null)
    if (settings) setBitrate(settings.defaultAudioBitrate)
    // Phase 4: fresh state for the new dialog.
    setMode('single')
    setClipEnabled(false)
    setClipStart('')
    setClipEnd('')
    setEmbedMetadata(settings?.embedMetadataDefault ?? false)
    setSubMode('embed')
    setAutoSubs(false)
    setThumbnailOnly(false)
    setSelectedIds(new Set())
    setSelectedMediaIds(new Set())
    setPrevMediaUrl('')
    setBatchText('')
    setBatchLines([])
    setBatchChecking(false)
    setRuleText('')
    setRuleBusy(false)
    setAppliedRule(null)
    setRuleVerdicts({})
    // Phase 7: fresh Smart state for the new dialog.
    setSmartName(null)
    setUseSmartName(true)
    setDuplicate(null)
    setDuplicateBypass(false)
    setSaveDirTouched(false)
    setRecordLive(false)
    setAutoSubsApplied(false)
    setAutoSubPicked(false)
  }
  // Phase 4: a fresh playlist defaults to all entries selected.
  if (dialogPlaylist && prevPlaylistUrl !== dialogPlaylist.url) {
    setPrevPlaylistUrl(dialogPlaylist.url)
    setSelectedIds(new Set(dialogPlaylist.entries.map((e) => e.id)))
  }
  if (!dialogPlaylist && prevPlaylistUrl) {
    setPrevPlaylistUrl('')
  }
  // Cobalt-inspired multi-media picker: a fresh multi-media post defaults
  // to all items selected (same pattern as the playlist above).
  const mediaItems =
    dialogInfo?.mediaItems && dialogInfo.mediaItems.length > 1 ? dialogInfo.mediaItems : null
  if (mediaItems && prevMediaUrl !== dialogInfo?.url) {
    setPrevMediaUrl(dialogInfo?.url ?? '')
    setSelectedMediaIds(new Set(mediaItems.map((m) => m.id)))
  }
  if (!mediaItems && prevMediaUrl) {
    setPrevMediaUrl('')
  }
  if (!dialogOpen && prevDialog.open) {
    setPrevDialog({ open: false, url: '' })
  }

  // Default quality: Settings value when the video has it, else the
  // highest available row at or below 1080p.
  const rows = useMemo(() => {
    if (!dialogInfo) return []
    const videoFormats = dialogInfo.formats.filter((f) => f.height !== null)
    const audioOnly = dialogInfo.formats.filter((f) => f.height === null && !f.combined)
    const bestAudioSize =
      audioOnly.length > 0 ? Math.max(...audioOnly.map((f) => f.filesize ?? 0)) : null
    // v1.6: rows come from the formats' actual heights (desc), each
    // labeled by its real dimensions — a 3440×1440 tier is visible and
    // a 2560×1080 ultrawide is no longer called "1080p".
    const heights = [...new Set(videoFormats.map((f) => f.height as number))].sort((a, b) => b - a)
    return heights.map((h) => {
      const atHeight = videoFormats.filter((f) => f.height === h)
      const combined = atHeight.find((f) => f.combined)
      const videoOnly = atHeight
        .filter((f) => !f.combined)
        .sort((a, b) => (b.filesize ?? 0) - (a.filesize ?? 0))[0]
      let size: number | null = null
      if (combined?.filesize) size = combined.filesize
      else if (videoOnly?.filesize && bestAudioSize) size = videoOnly.filesize + bestAudioSize
      else if (videoOnly?.filesize && bestAudioSize === null) size = videoOnly.filesize
      const width = Math.max(0, ...atHeight.map((f) => f.width ?? 0)) || null
      return { height: h, width, size, label: qualityLabelFor(h, width) }
    })
  }, [dialogInfo])

  // Default quality: Settings value when the video has it, else the
  // highest available row at or below 1080p. Derived, not synced state —
  // the user picking a row overrides it for this dialog only.
  const defaultHeight = useMemo(() => {
    // No rows (playlist/batch mode, or an audio-only video): the Settings
    // default is the quality — the height is picked without a format list.
    if (rows.length === 0) return Number(settings?.defaultVideoQuality ?? '1080')
    const wanted = Number(settings?.defaultVideoQuality ?? '1080')
    const exact = rows.find((r) => r.height === wanted)
    const fallback = rows.filter((r) => r.height <= 1080).sort((a, b) => b.height - a.height)[0]
    return (exact ?? fallback ?? rows[0]).height
  }, [rows, settings?.defaultVideoQuality])
  const height = heightOverride ?? defaultHeight

  // Next-level: a live stream is recorded, not downloaded.
  const isLive = dialogInfo?.isLive === true
  // Phase 4: clip validation (end > start, inside the video when known).
  const duration = dialogInfo?.duration ?? null
  const clipStartSec = clipEnabled ? parseClipTime(clipStart) : null
  const clipEndSec = clipEnabled && clipEnd.trim() ? parseClipTime(clipEnd) : null
  const clipValid =
    !clipEnabled ||
    (clipStartSec !== null &&
      clipStartSec >= 0 &&
      (clipEndSec === null || clipEndSec > clipStartSec) &&
      (duration === null || clipStartSec < duration) &&
      (clipEndSec === null || duration === null || clipEndSec <= duration))
  const clipDurationSec =
    clipEnabled && clipValid && clipStartSec !== null
      ? clipEndSec !== null
        ? clipEndSec - clipStartSec
        : duration !== null
          ? duration - clipStartSec
          : null
      : null
  // Phase 4: what subtitles actually exist for the chosen language.
  const hasSubs = dialogInfo ? dialogInfo.subtitleLangs.includes(subLang) : false
  const hasAuto = dialogInfo ? dialogInfo.autoCaptionLangs.includes(subLang) : false
  const subsAvailable = hasSubs || hasAuto
  // A subtitles request for a language with no subs would fail the whole
  // download in yt-dlp — drop it instead, with the hint below.
  const effectiveSubtitles = subtitles && subsAvailable
  // v1.5: only ticked draft cards start; the footer counts those.
  const readyCount = batchLines.filter((l) => l.status === 'ready' && l.selected).length
  // Issue #6: the exact conditions of the footer Download button — the
  // Ctrl+Enter shortcut only fires when the button would be enabled.
  const submitDisabled =
    busy ||
    (mode === 'batch'
      ? readyCount === 0 || batchChecking
      : dialogPlaylist
        ? selectedIds.size === 0
        : mediaItems
          ? selectedMediaIds.size === 0
          : clipEnabled && !recordLive && dialogInfo !== null && !thumbnailOnly && !clipValid)

  // Phase 7: organizer + smart name — runs once per fetched info/tab/quality.
  // (Hooks must live above the early return below.)
  useEffect(() => {
    if (!dialogOpen) return
    if (!dialogInfo && !dialogPlainFile) return
    // No "already ran" guard needed: the effect only re-runs when its
    // deps change, categorize is skipped once the user picks a folder
    // (saveDirTouched), and the naming call is idempotent.
    if (typeof window.dovira === 'undefined') return
    const s = settings
    if (!s) return
    const kind = dialogInfo ? (tab === 'audio' ? 'audio' : 'video') : 'file'
    const fname = dialogInfo
      ? tab === 'audio'
        ? `${sanitizeName(dialogInfo.title)}.mp3`
        : `${sanitizeName(dialogInfo.title)}.${s.videoContainer ?? 'mp4'}`
      : (dialogPlainFile?.filename ?? 'download')
    if (s.smartOrganizer && !saveDirTouched) {
      void window.dovira
        .smartCategorize({
          filename: fname,
          kind,
          site: dialogInfo?.site ?? null,
          duration: dialogInfo?.duration ?? null,
          ytCategory: dialogInfo?.ytCategory ?? null
        })
        .then((cat) => {
          setSaveDir(cat.folder)
        })
        .catch(() => {
          // Keep the default folder — the organizer is a convenience.
        })
    }
    if (s.smartNaming && dialogInfo) {
      void window.dovira
        .smartSuggestName({
          filename: fname,
          title: dialogInfo.title,
          height: tab === 'video' ? height : null,
          uploader: dialogInfo.uploader
        })
        .then((r) => {
          setSmartName(r.name !== fname ? r.name : null)
        })
        .catch(() => {
          // Keep the plain name.
        })
    }
  }, [dialogOpen, dialogInfo, dialogPlainFile, tab, settings, height, saveDirTouched])

  // Next-level: auto subtitles — when info arrives and the setting is
  // on, pre-check subtitles with the picked language (Settings language
  // first, English next, auto-captions as a fallback). Render-time
  // adjustment (the dialog's established pattern — the reset block
  // above does the same) with a once-per-dialog guard, so a manual
  // uncheck is never re-applied.
  if (dialogOpen && dialogInfo && !autoSubsApplied && settings?.autoSubtitles) {
    setAutoSubsApplied(true)
    const pick = pickSubtitles(
      dialogInfo.subtitleLangs ?? [],
      dialogInfo.autoCaptionLangs ?? [],
      settings.subtitleLang ?? 'en',
      true
    )
    if (pick) {
      setSubtitles(true)
      setSubLang(pick.lang)
      setAutoSubs(pick.autoSubs)
      setAutoSubPicked(true)
    }
  }

  if (!dialogOpen) return <></>

  const container = settings?.videoContainer ?? 'mp4'
  const baseFilename =
    dialogInfo && tab === 'video'
      ? `${sanitizeName(dialogInfo.title)}.${container}`
      : dialogInfo && tab === 'audio'
        ? `${sanitizeName(dialogInfo.title)}.mp3`
        : dialogPlainFile
          ? dialogPlainFile.filename
          : 'download'
  // Phase 7: the smart name (previewed below) replaces the plain name
  // unless the user unchecked it. A live recording is always a plain
  // .ts file — no smart name, no container choice.
  const filename =
    isLive && recordLive
      ? `${sanitizeName(dialogInfo?.title ?? 'live')}.ts`
      : smartName && useSmartName && dialogInfo
        ? smartName
        : baseFilename
  // Playlist/batch show the folder (each entry gets its own filename).
  const savePath =
    dialogPlaylist || mode === 'batch' || mediaItems
      ? saveDir || settings?.downloadDir || ''
      : saveDir
        ? `${saveDir}\\${filename}`
        : filename

  // Phase 7: duplicate pre-check (DB + destination folder). Issue #2: the
  // plain-file path uses the same check — a re-added .zip shows the panel
  // instead of only the duplicate error text.
  const checkDup = async (): Promise<{
    duplicate: boolean
    kind?: 'url' | 'remote' | 'file'
    existingId?: string
    existingName?: string
    existingSize?: number | null
    existingCompletedAt?: number | null
  } | null> => {
    if (typeof window.dovira === 'undefined') return null
    try {
      if (dialogInfo) {
        return await window.dovira.smartCheckDuplicate({
          url: dialogInfo.url,
          filename,
          saveDir: saveDir || settings?.downloadDir || '',
          totalBytes: rows.find((r) => r.height === height)?.size ?? null,
          remoteId:
            dialogInfo.videoId && dialogInfo.extractor
              ? `${dialogInfo.extractor}:${dialogInfo.videoId}`
              : null,
          formatId: tab === 'video' ? `${height}p` : `mp3-${bitrate}`,
          // v1.6: kind-aware — a downloaded video must not block the
          // same URL's audio (and vice versa).
          kind: tab === 'video' ? 'video' : 'audio'
        })
      }
      if (dialogPlainFile) {
        return await window.dovira.smartCheckDuplicate({
          // v1.6: the unwrapped target (the queue stores that URL).
          url: dialogPlainFile.url,
          filename: dialogPlainFile.filename,
          saveDir: saveDir || settings?.downloadDir || '',
          totalBytes: dialogPlainFile.size ?? null,
          remoteId: null,
          formatId: null,
          kind: 'file'
        })
      }
      return null
    } catch {
      return null
    }
  }

  // Phase 7: the duplicate panel's three answers. Re-download and Keep
  // both both proceed — the queue's unique-path resolver adds the (1)
  // suffix when the file already exists on disk.
  const resolveDuplicate = (choice: 'redownload' | 'skip' | 'keep-both'): void => {
    if (choice === 'skip') {
      closeDialog()
      return
    }
    setDuplicate(null)
    setDuplicateBypass(true)
    void submit(true)
  }

  // Issue #4: jump to the existing file's folder — by DB id when the
  // duplicate came from the history, by path when it is only on disk.
  const openDuplicateFolder = async (): Promise<void> => {
    if (!duplicate || typeof window.dovira === 'undefined') return
    try {
      if (duplicate.existingId) {
        await window.dovira.showInFolder(duplicate.existingId)
        return
      }
      if (duplicate.existingName) {
        const dir = saveDir || settings?.downloadDir || ''
        if (dir) await window.dovira.showPathInFolder(`${dir}\\${duplicate.existingName}`)
      }
    } catch {
      // Best-effort — the panel stays open.
    }
  }

  const submit = async (bypassDup = duplicateBypass): Promise<void> => {
    if (busy) return
    // Phase 4: batch mode — the footer button is "Download all (n)".
    if (mode === 'batch') {
      await submitBatch()
      return
    }
    // Phase 4: torrent — plain addDownload; the queue routes it to aria2.
    if (dialogTorrent) {
      setBusy(true)
      const res = await window.dovira.addDownload(dialogUrl || url)
      setBusy(false)
      if (res.ok) {
        closeDialog()
      } else {
        setSubmitError(res.error ?? 'unknown')
      }
      return
    }
    // Phase 4: playlist — the selected entries, one quality for all.
    if (dialogPlaylist) {
      await submitPlaylist()
      return
    }
    // Phase 4: thumbnail-only — just the .jpg, no media.
    if (dialogInfo && thumbnailOnly) {
      setBusy(true)
      const res = await addThumbnailOnly(dialogInfo.url, saveDir ? saveDir : undefined)
      setBusy(false)
      if (!res.ok) setSubmitError(res.error ?? 'unknown')
      return
    }
    // Cobalt-inspired multi-media picker — the selected items, one quality for all.
    if (dialogInfo?.mediaItems && dialogInfo.mediaItems.length > 1) {
      await submitMediaItems()
      return
    }
    if (!dialogInfo && !dialogPlainFile) {
      if (url.trim()) void fetchInfo(url)
      return
    }
    if (dialogPlainFile) {
      // Issue #2: plain files get the same duplicate pre-check + panel as
      // videos (Re-download / Skip / Keep both).
      if (settings?.smartDuplicates && !bypassDup) {
        setBusy(true)
        const dup = await checkDup()
        setBusy(false)
        if (dup?.duplicate) {
          setDuplicate(dup)
          return
        }
      }
      setBusy(true)
      const res = await window.dovira.addDownload(dialogUrl || url, saveDir ? saveDir : undefined, {
        skipDuplicateCheck: bypassDup,
        // v1.9: LAN fetch plan when the user kept the LAN chip on.
        ...(lanOffer && useLan
          ? {
              lanPeerId: lanOffer.peerId,
              lanPeerName: lanOffer.peerName,
              lanHash: lanOffer.sha256,
              lanSize: lanOffer.size
            }
          : {})
      })
      setBusy(false)
      if (res.ok) {
        closeDialog()
      } else if (res.error === 'duplicate') {
        // Safety-net race: the file appeared after the pre-check.
        const dup = await checkDup()
        if (dup?.duplicate) setDuplicate(dup)
        else setSubmitError(res.error ?? 'unknown')
      } else {
        setSubmitError(res.error ?? 'unknown')
      }
      return
    }
    if (!dialogInfo) return
    if (clipEnabled && !recordLive && !clipValid) return
    const opts: AddOptions =
      tab === 'video'
        ? {
            url: dialogInfo.url,
            kind: 'video',
            formatId: `${height}p`,
            formatString: `bv*[height<=${height}]+ba/b[height<=${height}]`,
            // v1.6: the row's real label (e.g. 3440×1440), not just "1440p".
            qualityLabel: rows.find((r) => r.height === height)?.label ?? `${height}p`,
            // v1.4.1: the format size the duplicate pre-check used — the
            // queue's safety net compares name+size with this SAME number.
            totalBytes: rows.find((r) => r.height === height)?.size ?? null,
            subtitles: effectiveSubtitles,
            subLang,
            embedThumbnail,
            embedMetadata,
            // A live recording has no clips — the stream has no end.
            clipStart: recordLive ? null : clipEnabled ? clipStart.trim() : null,
            clipEnd: recordLive ? null : clipEnabled && clipEnd.trim() ? clipEnd.trim() : null,
            subMode,
            autoSubs,
            thumbnailOnly: false,
            useArchive: false,
            savePath,
            filename,
            title: dialogInfo.title,
            thumbnailUrl: dialogInfo.thumbnail,
            // Next-level: live-stream recording (yt-dlp --hls-use-mpegts).
            liveRecord: isLive && recordLive
          }
        : {
            url: dialogInfo.url,
            kind: 'audio',
            formatId: `mp3-${bitrate}`,
            formatString: 'bestaudio',
            qualityLabel: `${bitrate} kbps`,
            // v1.4.1: same size the duplicate pre-check used (see the
            // video branch) — keeps the safety net in agreement.
            totalBytes: rows.find((r) => r.height === height)?.size ?? null,
            subtitles: false,
            subLang,
            embedThumbnail,
            embedMetadata,
            clipStart: null,
            clipEnd: null,
            subMode: 'embed',
            autoSubs: false,
            thumbnailOnly: false,
            useArchive: false,
            savePath,
            filename,
            title: dialogInfo.title,
            thumbnailUrl: dialogInfo.thumbnail
          }
    // Phase 7: duplicate pre-check — the panel offers Re-download /
    // Skip / Keep both. Bypassed after the user already chose.
    if (settings?.smartDuplicates && !bypassDup) {
      setBusy(true)
      const dup = await checkDup()
      setBusy(false)
      if (dup?.duplicate) {
        setDuplicate(dup)
        return
      }
    }
    setBusy(true)
    const res = await addWithOptions({
      ...opts,
      videoId: dialogInfo.videoId,
      extractor: dialogInfo.extractor,
      height: tab === 'video' ? height : null,
      uploader: dialogInfo.uploader,
      // The dialog already decided the filename (smart or plain).
      applySmartName: false,
      skipDuplicateCheck: bypassDup
    })
    setBusy(false)
    if (!res.ok) {
      // Safety-net race: the file appeared after the pre-check.
      if (res.error === 'duplicate') {
        const dup = await checkDup()
        if (dup?.duplicate) setDuplicate(dup)
      }
      setSubmitError(res.error ?? 'unknown')
      setSubmitDetail(res.errorDetail ?? null)
    }
  }

  // v2.0: Study-pack transcript search for the clip finder above.
  const runStudySearch = async (): Promise<void> => {
    if (!dialogInfo || !studyQuery.trim() || studySearchBusy) return
    setStudySearchBusy(true)
    setStudySearchError(null)
    setStudyMatches([])
    try {
      const res = await window.dovira.studySearchTranscript(dialogInfo.url, studyQuery.trim())
      if (res.ok) setStudyMatches(res.matches)
      else setStudySearchError(res.error ?? 'unknown')
    } finally {
      setStudySearchBusy(false)
    }
  }

  // v2.0: add the fetched playlist as a Study course (module
  // folders + subtitles + notes) instead of a flat batch.
  const submitAsCourse = async (): Promise<void> => {
    if (!dialogPlaylist || busy) return
    const selected = dialogPlaylist.entries
      .map((e, i) => (selectedIds.has(e.id) ? i + 1 : null))
      .filter((n): n is number => n !== null)
    if (selected.length === 0) return
    setBusy(true)
    try {
      const res = await window.dovira.studyAddCourse(dialogPlaylist.url, selected, {
        quality: `${height}`,
        subtitles: true
      })
      if (res.ok) {
        closeDialog()
        showToast('toast.studyCourseAdded', { n: res.added ?? 0 })
      } else {
        setSubmitError(res.error ?? 'unknown')
      }
    } finally {
      setBusy(false)
    }
  }

  // Phase 4: playlist submit — every selected entry with the chosen quality.
  const submitPlaylist = async (): Promise<void> => {
    if (!dialogPlaylist || busy) return
    const selected = dialogPlaylist.entries.filter((e) => selectedIds.has(e.id))
    if (selected.length === 0) return
    const items: AddOptions[] = selected.map((e) => {
      const name =
        tab === 'video' ? `${sanitizeName(e.title)}.${container}` : `${sanitizeName(e.title)}.mp3`
      return {
        url: e.url,
        kind: tab,
        formatId: tab === 'video' ? `${height}p` : `mp3-${bitrate}`,
        formatString:
          tab === 'video' ? `bv*[height<=${height}]+ba/b[height<=${height}]` : 'bestaudio',
        qualityLabel: tab === 'video' ? `${height}p` : `${bitrate} kbps`,
        subtitles: false,
        subLang,
        embedThumbnail: tab === 'video' ? embedThumbnail : false,
        embedMetadata,
        clipStart: null,
        clipEnd: null,
        subMode: 'embed',
        autoSubs: false,
        thumbnailOnly: false,
        // Playlist items skip videos already in the archive when the
        // setting is on; single re-downloads never do (plan §1).
        useArchive: settings?.playlistSkipDownloaded ?? false,
        savePath: saveDir ? `${saveDir}\\${name}` : name,
        filename: name,
        title: e.title,
        thumbnailUrl: e.thumbnail
      }
    })
    setBusy(true)
    await addPlaylist(items)
    setBusy(false)
  }

  // Cobalt-inspired multi-media picker submit — every selected item gets
  // its own info fetch (its own title/thumbnail/formats) and is added with
  // the dialog's quality; plain-file items go through addDownload.
  // All added → close + one toast; none added → stay open with the error
  // (a duplicate is reported as a duplicate, not a failure).
  const submitMediaItems = async (): Promise<void> => {
    if (!dialogInfo?.mediaItems || busy) return
    const selected = dialogInfo.mediaItems.filter((m) => selectedMediaIds.has(m.id))
    if (selected.length === 0) return
    setBusy(true)
    let added = 0
    let failed = 0
    let duplicates = 0
    for (const item of selected) {
      try {
        const res = await window.dovira.fetchInfo(item.url)
        if (res.ok && res.info) {
          const addRes = await window.dovira.addWithOptions(
            buildMediaOptions({
              info: res.info,
              settings,
              height,
              bitrate,
              saveDir: saveDir || settings?.downloadDir || '',
              kind: tab
            })
          )
          if (addRes.ok) added++
          else if (addRes.error === 'duplicate') duplicates++
          else failed++
        } else if (res.ok && res.plainFile) {
          const addRes = await window.dovira.addDownload(item.url, saveDir ? saveDir : undefined)
          if (addRes.ok) added++
          else if (addRes.error === 'duplicate') duplicates++
          else failed++
        } else {
          failed++
        }
      } catch {
        failed++
      }
    }
    setBusy(false)
    if (added > 0) {
      closeDialog()
      await refresh()
      showToast('toast.playlistAdded', { n: added })
      return
    }
    if (duplicates > 0 && failed === 0) {
      setSubmitError('duplicate')
      return
    }
    setSubmitError('unknown')
  }

  // Phase 4: batch "Check links" — fetchInfo for up to 5 lines in parallel.
  // A line that resolves to a playlist expands into its entries (capped at
  // 200 lines total).
  const checkBatch = async (): Promise<void> => {
    const urls = [
      ...new Set(
        batchText
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)
      )
    ]
    if (urls.length === 0 || batchChecking) return
    setBatchChecking(true)
    setBatchLines(
      urls.map((url) => ({
        url,
        status: 'checking' as const,
        selected: false,
        category: 'Others' as const
      }))
    )
    const results: BatchLine[] = []
    for (let i = 0; i < urls.length; i += 5) {
      const chunk = urls.slice(i, i + 5)
      const settled = await Promise.all(
        chunk.map(async (u): Promise<BatchLine[]> => {
          try {
            const res = await window.dovira.fetchInfo(u)
            if (res.ok && res.playlist) {
              return res.playlist.entries.map((e) => ({
                url: e.url,
                status: 'ready' as const,
                title: e.title,
                kind: 'video' as const,
                selected: true,
                category: guessCategory(e.title, 'video')
              }))
            }
            if (res.ok && res.info) {
              const hasVideo = res.info.formats.some((f) => f.height !== null)
              return [
                {
                  url: u,
                  status: 'ready' as const,
                  title: res.info.title,
                  kind: hasVideo ? ('video' as const) : ('audio' as const),
                  info: res.info,
                  selected: true,
                  sizeBytes: estimateFormatsSize(res.info.formats, height),
                  category: guessCategory(res.info.title, hasVideo ? 'video' : 'audio')
                }
              ]
            }
            if (res.ok && res.plainFile) {
              return [
                {
                  url: u,
                  status: 'ready' as const,
                  title: res.plainFile.filename,
                  kind: 'file' as const,
                  plainFile: res.plainFile,
                  selected: true,
                  category: guessCategory(res.plainFile.filename, 'file'),
                  sizeBytes: res.plainFile.size
                }
              ]
            }
            if (res.ok && res.torrent) {
              return [
                {
                  url: u,
                  status: 'ready' as const,
                  title: res.torrent.name,
                  kind: 'file' as const,
                  selected: true,
                  category: guessCategory(res.torrent.name, 'file')
                }
              ]
            }
            return [
              {
                url: u,
                status: 'failed' as const,
                error: res.error ?? 'unknown',
                selected: false,
                category: 'Others' as const
              }
            ]
          } catch {
            return [
              {
                url: u,
                status: 'failed' as const,
                error: 'unknown',
                selected: false,
                category: 'Others' as const
              }
            ]
          }
        })
      )
      results.push(...settled.flat())
      setBatchLines([
        ...results.slice(0, 200),
        ...urls.slice(i + 5).map((url) => ({
          url,
          status: 'checking' as const,
          selected: false,
          category: 'Others' as const
        }))
      ])
    }
    setBatchLines(results.slice(0, 200))
    setBatchChecking(false)
  }

  // v1.8: AI batch rules — parse the natural-language rule in main,
  // judge the current list, tick matches and annotate exclusions.
  const extOfLine = (l: BatchLine): string | null => {
    const fromName = (name: string | undefined): string | null => {
      if (!name) return null
      const m = /\.([a-z0-9]{2,5})(?:\?|#|$)/i.exec(name)
      return m ? m[1].toLowerCase() : null
    }
    return (
      fromName(l.plainFile?.filename) ??
      l.info?.formats.find((f) => f.ext)?.ext?.toLowerCase() ??
      fromName(l.url)
    )
  }

  const applyRuleToBatch = async (): Promise<void> => {
    const text = ruleText.trim()
    if (!text || ruleBusy) return
    setRuleBusy(true)
    try {
      const rule = await window.dovira.parseRule(text)
      const items: RuleItem[] = batchLines.map((l, i) => ({
        id: `b${i}`,
        title: l.title ?? l.url,
        kind: l.kind,
        sizeBytes: estimateFormatsSize(l.info?.formats ?? [], height) ?? l.sizeBytes ?? null,
        heights: l.info?.formats
          .map((f) => f.height)
          .filter((h): h is number => typeof h === 'number' && h > 0),
        ext: extOfLine(l),
        subtitleLangs: l.info?.subtitleLangs,
        autoCaptionLangs: l.info?.autoCaptionLangs,
        durationSec: l.info?.duration ?? null
      }))
      const verdicts = await window.dovira.applyRule(rule, items)
      const byId = new Map(verdicts.map((v) => [v.id, v]))
      setBatchLines((prev) =>
        prev.map((l, i) => {
          const v = byId.get(`b${i}`)
          if (l.status !== 'ready' || !v) return l
          return { ...l, selected: v.match, ruleReasons: v.match ? undefined : v.reasons }
        })
      )
      setAppliedRule(rule)
      setRuleVerdicts(Object.fromEntries(verdicts.map((v) => [v.id, v])))
    } finally {
      setRuleBusy(false)
    }
  }

  const applyRuleToPlaylist = async (): Promise<void> => {
    const text = ruleText.trim()
    if (!text || ruleBusy || !dialogPlaylist) return
    setRuleBusy(true)
    try {
      const rule = await window.dovira.parseRule(text)
      // Playlist entries carry only title + duration — size/height/
      // subtitle constraints pass honestly (main never excludes what
      // it cannot prove).
      const items: RuleItem[] = dialogPlaylist.entries.map((e) => ({
        id: e.id,
        title: e.title,
        durationSec: e.duration
      }))
      const verdicts = await window.dovira.applyRule(rule, items)
      setSelectedIds(new Set(verdicts.filter((v) => v.match).map((v) => v.id)))
      setAppliedRule(rule)
      setRuleVerdicts(Object.fromEntries(verdicts.map((v) => [v.id, v])))
    } finally {
      setRuleBusy(false)
    }
  }

  const clearRule = (): void => {
    setAppliedRule(null)
    setRuleVerdicts({})
    setRuleText('')
    setBatchLines((prev) =>
      prev.map((l) => (l.status === 'ready' ? { ...l, selected: true, ruleReasons: undefined } : l))
    )
    if (dialogPlaylist) setSelectedIds(new Set(dialogPlaylist.entries.map((e) => e.id)))
  }

  const ruleMatchedCount = Object.values(ruleVerdicts).filter((v) => v.match).length
  const ruleTotalCount = Object.keys(ruleVerdicts).length

  // Phase 4: batch "Download all" — videos at the Settings default quality,
  // audio-only URLs as 320kbps MP3, plain files + torrents via addDownload.
  const submitBatch = async (): Promise<void> => {
    const ready = batchLines.filter((l) => l.status === 'ready' && l.selected)
    if (ready.length === 0 || busy) return
    setBusy(true)
    let added = 0
    for (const line of ready) {
      try {
        if (line.kind === 'file') {
          const folder = settings
            ? folderForCategory(settings, line.category)
            : saveDir || undefined
          const res = await window.dovira.addDownload(line.url, folder, {
            category: line.category
          })
          if (res.ok) added++
        } else {
          const isAudio = line.kind === 'audio'
          const name = `${sanitizeName(line.title ?? 'download')}.${isAudio ? 'mp3' : container}`
          const opts: AddOptions = {
            url: line.url,
            kind: isAudio ? 'audio' : 'video',
            formatId: isAudio ? 'mp3-320' : `${height}p`,
            formatString: isAudio ? 'bestaudio' : `bv*[height<=${height}]+ba/b[height<=${height}]`,
            qualityLabel: isAudio ? '320 kbps' : `${height}p`,
            subtitles: false,
            subLang: settings?.subtitleLang ?? 'en',
            embedThumbnail: false,
            embedMetadata: settings?.embedMetadataDefault ?? false,
            clipStart: null,
            clipEnd: null,
            subMode: 'embed',
            autoSubs: false,
            thumbnailOnly: false,
            useArchive: settings?.playlistSkipDownloaded ?? false,
            savePath: settings
              ? `${folderForCategory(settings, line.category)}\\${name}`
              : saveDir
                ? `${saveDir}\\${name}`
                : name,
            category: line.category,
            filename: name,
            title: line.title ?? null,
            thumbnailUrl: line.info?.thumbnail ?? null
          }
          const res = await window.dovira.addWithOptions(opts)
          if (res.ok) added++
        }
      } catch {
        // One bad line must not stop the rest of the batch.
      }
    }
    setBusy(false)
    closeDialog()
    await refresh()
    showToast('toast.batchAdded', { n: added })
  }

  const importBatch = async (): Promise<void> => {
    const urls = await importBatchFile()
    if (urls) setBatchText(urls.join('\n'))
  }

  const pickSaveDir = async (): Promise<void> => {
    const dir = await window.dovira.pickFolder()
    if (dir) {
      setSaveDir(dir)
      // Phase 7: a hand-picked folder wins — the organizer stops overriding it.
      setSaveDirTouched(true)
    }
  }

  // v1.8: the AI-rule bar shared by the batch draft + playlist lists.
  const ruleBar = (onApply: () => Promise<void>, checking = false): React.JSX.Element | null => {
    if (!settings?.aiRulesEnabled) return null
    return (
      <div className="mt-3" data-testid="rule-bar">
        <div className="flex gap-2">
          <input
            className="input flex-1 text-[13px]"
            value={ruleText}
            placeholder={t('dialog.rulePlaceholder')}
            aria-label={t('dialog.ruleTitle')}
            data-testid="rule-input"
            onChange={(e) => setRuleText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                void onApply()
              }
            }}
          />
          <button
            className="btn btn-sm shrink-0"
            data-testid="rule-apply"
            disabled={ruleBusy || checking || !ruleText.trim()}
            onClick={() => void onApply()}
          >
            {ruleBusy ? t('app.loading') : t('dialog.ruleApply')}
          </button>
          {appliedRule && (
            <button className="btn btn-ghost btn-sm shrink-0" onClick={clearRule}>
              {t('dialog.ruleClear')}
            </button>
          )}
        </div>
        {appliedRule && (
          <div className="mt-1 text-[12px] text-[var(--muted)]" data-testid="rule-summary">
            {t('dialog.ruleMatched', { n: ruleMatchedCount, total: ruleTotalCount })}
            {appliedRule.unparsed.length > 0 &&
              ` · ${t('dialog.ruleUnparsed', { parts: appliedRule.unparsed.join(' · ') })}`}
          </div>
        )}
      </div>
    )
  }

  const pasteFromClipboard = async (): Promise<void> => {
    try {
      const text = await navigator.clipboard.readText()
      if (text.trim()) {
        setUrl(text.trim())
        void fetchInfo(text.trim())
      }
    } catch {
      // Clipboard read needs focus — the user can paste manually instead.
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/60 p-4 pt-[10vh]"
      onClick={closeDialog}
    >
      <div
        className="card max-h-[80vh] w-full max-w-[560px] overflow-y-auto p-5"
        role="dialog"
        aria-label={t('dialog.title')}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') closeDialog()
          // Issue #6: Ctrl+Enter (Cmd+Enter on macOS) submits — but never
          // while the duplicate panel is open or a fetch is still running.
          if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
            e.preventDefault()
            if (!duplicate && !dialogLoading && !submitDisabled) void submit()
            return
          }
          if (e.key === 'Enter' && !dialogLoading && mode === 'single') void submit()
        }}
      >
        <div className="flex items-center justify-between">
          <h2 className="text-[16px] font-semibold">{t('dialog.title')}</h2>
          <button
            className="icon-btn"
            onClick={closeDialog}
            aria-label="Close"
            title={t('dialog.cancel')}
          >
            <IconClose size={15} />
          </button>
        </div>

        <div className="seg-tabs mt-3" role="tablist">
          <button
            className={`seg-tab ${mode === 'single' ? 'seg-tab-active' : ''}`}
            onClick={() => setMode('single')}
          >
            {t('dialog.single')}
          </button>
          <button
            className={`seg-tab ${mode === 'batch' ? 'seg-tab-active' : ''}`}
            onClick={() => setMode('batch')}
          >
            {t('dialog.batch')}
          </button>
        </div>

        {mode === 'single' && (
          <div className="mt-3 flex gap-2">
            <input
              className="input flex-1"
              value={url}
              placeholder="https://..."
              onChange={(e) => setUrl(e.target.value)}
              onKeyDown={(e) => {
                // Issue #6: Ctrl+Enter is the submit shortcut (handled by
                // the dialog card) — it must not also re-fetch the info.
                if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) void fetchInfo(url)
              }}
              autoFocus
            />
            <button className="btn" onClick={() => void pasteFromClipboard()}>
              {t('dialog.paste')}
            </button>
          </div>
        )}

        {mode === 'batch' && (
          <div className="mt-4 space-y-3">
            <div className="text-[13px] text-[var(--muted)]">{t('dialog.batchHint')}</div>
            <textarea
              className="input w-full"
              rows={6}
              value={batchText}
              placeholder={t('dialog.batchPlaceholder')}
              onChange={(e) => setBatchText(e.target.value)}
            />
            <div className="flex gap-2">
              <button className="btn btn-sm" onClick={() => void importBatch()}>
                {t('dialog.batchImport')}
              </button>
              <button
                className="btn btn-sm"
                disabled={batchChecking || !batchText.trim()}
                onClick={() => void checkBatch()}
              >
                {batchChecking ? t('app.loading') : t('dialog.batchCheck')}
              </button>
            </div>
            {batchLines.length > 0 && ruleBar(applyRuleToBatch, batchChecking)}
            {batchLines.length > 0 && (
              <div className="max-h-[300px] space-y-2 overflow-y-auto pr-1">
                <div className="text-[12px] text-[var(--muted)]">{t('dialog.batchDraftHint')}</div>
                {batchLines.map((l, i) => (
                  <div
                    key={`${l.url}-${i}`}
                    data-testid="batch-draft-card"
                    className={`batch-draft-card ${l.status === 'ready' && !l.selected ? 'batch-draft-off' : ''}`}
                  >
                    <input
                      type="checkbox"
                      checked={l.selected}
                      disabled={l.status !== 'ready'}
                      onChange={(e) =>
                        setBatchLines((prev) =>
                          prev.map((x, xi) => (xi === i ? { ...x, selected: e.target.checked } : x))
                        )
                      }
                      aria-label={t('selection.select')}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[13px] font-medium" title={l.title ?? l.url}>
                        {l.title ?? l.url}
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-[var(--muted)]">
                        <span className="truncate" title={l.url}>
                          {l.url}
                        </span>
                        {l.sizeBytes ? <span>{formatBytes(l.sizeBytes)}</span> : null}
                        {l.status === 'ready' && settings ? (
                          <span
                            className="truncate"
                            title={folderForCategory(settings, l.category)}
                          >
                            {folderForCategory(settings, l.category)}
                          </span>
                        ) : null}
                      </div>
                      {l.ruleReasons && l.ruleReasons.length > 0 && (
                        <div className="mt-0.5 text-[11px] text-[var(--warning)]">
                          {t('dialog.ruleExcluded')}: {l.ruleReasons.map((r) => t(r)).join(' · ')}
                        </div>
                      )}
                    </div>
                    {l.status === 'ready' ? (
                      <select
                        className="input selection-select"
                        value={l.category}
                        onChange={(e) =>
                          setBatchLines((prev) =>
                            prev.map((x, xi) =>
                              xi === i ? { ...x, category: e.target.value as DownloadCategory } : x
                            )
                          )
                        }
                        aria-label={t('drawer.category')}
                      >
                        {CATEGORY_LIST.map((c) => (
                          <option key={c} value={c}>
                            {t(`category.${c}`)}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <span className="shrink-0 text-[12px] text-[var(--muted)]">
                        {l.status === 'checking'
                          ? '…'
                          : l.status === 'failed'
                            ? `${t('dialog.batchFailed')} · ${t(errorKey(l.error ?? null))}`
                            : ''}
                      </span>
                    )}
                    <button
                      className="icon-btn icon-btn-sm shrink-0"
                      title={t('card.remove')}
                      onClick={() => setBatchLines((prev) => prev.filter((_, xi) => xi !== i))}
                    >
                      <IconClose size={13} />
                    </button>
                  </div>
                ))}
              </div>
            )}
            <div className="flex items-center gap-2 text-[13px]">
              <span className="inline-flex shrink-0 items-center gap-1.5 text-[var(--muted)]">
                <IconFolder size={14} />
                {t('dialog.saveTo')}:
              </span>
              <span className="min-w-0 flex-1 truncate" title={savePath}>
                {savePath}
              </span>
              <button className="btn btn-sm shrink-0" onClick={() => void pickSaveDir()}>
                {t('dialog.change')}
              </button>
            </div>
          </div>
        )}

        {dialogLoading && (
          <div className="mt-4 space-y-2">
            <div className="h-[90px] w-[160px] animate-pulse rounded-lg bg-[var(--surface-2)]" />
            <div className="h-4 w-3/4 animate-pulse rounded bg-[var(--surface-2)]" />
            <div className="h-4 w-1/2 animate-pulse rounded bg-[var(--surface-2)]" />
            <div className="mt-2 text-[13px] text-[var(--muted)]">{t('dialog.loading')}</div>
            <button className="btn btn-ghost btn-sm" onClick={closeDialog}>
              {t('dialog.cancel')}
            </button>
          </div>
        )}

        {dialogError && !dialogLoading && (
          <div className="mt-4">
            <div className="flex items-start gap-2 text-[13px] text-[var(--danger)]">
              <IconAlert size={15} className="mt-0.5 shrink-0" />
              <span>{t(errorKey(dialogError))}</span>
            </div>
            <div className="mt-1 text-[11px] text-[var(--muted)]">
              {`code: ${dialogError}`}
              {dialogErrorDetail ? ` — ${dialogErrorDetail}` : ''}
            </div>
            {/* Issue #8: retry re-runs fetchInfo bypassing the cache (force). */}
            <button
              className="btn btn-sm mt-2"
              onClick={() => void fetchInfo(url || dialogUrl, true)}
            >
              {t('dialog.retry')}
            </button>
          </div>
        )}

        {dialogUnwrappedFrom && !dialogLoading && (
          <div className="dialog-unwrapped" data-testid="dialog-unwrapped">
            {t('dialog.unwrapped', {
              url: dialogInfo?.url ?? dialogPlainFile?.url ?? dialogPlaylist?.url ?? ''
            })}
          </div>
        )}

        {dialogInfo && !dialogLoading && (
          <div className="mt-4">
            <div className="flex gap-3">
              {dialogInfo.thumbnail && (
                <div className="relative h-[90px] w-[160px] shrink-0">
                  <img
                    src={dialogInfo.thumbnail}
                    alt=""
                    className="thumb h-full w-full"
                    onError={(e) => {
                      ;(e.target as HTMLImageElement).style.display = 'none'
                    }}
                  />
                  {dialogInfo.duration !== null && (
                    <span className="absolute bottom-1.5 right-1.5 rounded bg-black/70 px-1.5 py-0.5 text-[11px] tabular-nums text-white">
                      {formatEta(dialogInfo.duration)}
                    </span>
                  )}
                </div>
              )}
              <div className="min-w-0">
                <div
                  className="line-clamp-2 text-[15px] font-semibold leading-snug"
                  title={dialogInfo.title}
                >
                  {dialogInfo.title}
                </div>
                <div className="mt-1 text-[12px] text-[var(--muted)]">
                  {dialogInfo.duration !== null ? `${formatEta(dialogInfo.duration)}  ·  ` : ''}
                  {dialogInfo.uploader ?? ''}
                  {dialogInfo.site ? `  ·  ${dialogInfo.site}` : ''}
                </div>
              </div>
            </div>

            {/* Next-level: live-stream recording panel. */}
            {isLive && (
              <div className="mt-3 rounded-lg border border-[var(--border)] p-3">
                <div className="flex items-center gap-2 text-[13px] font-semibold">
                  <span className="text-[var(--danger)]">●</span>
                  {t('dialog.liveTitle')}
                </div>
                <div className="mt-1 text-[12px] text-[var(--muted)]">{t('dialog.liveHint')}</div>
                <label className="mt-2 flex cursor-pointer items-center gap-2 text-[13px]">
                  <input
                    type="checkbox"
                    checked={recordLive}
                    onChange={(e) => setRecordLive(e.target.checked)}
                  />
                  {t('dialog.liveRecord')}
                </label>
              </div>
            )}

            {smartName && smartName !== baseFilename && (
              <div className="mt-3 flex items-center gap-2 text-[13px]">
                <span className="min-w-0 flex-1 truncate text-[var(--muted)]" title={smartName}>
                  {t('add.smartName')}: <span className="text-[var(--text)]">{smartName}</span>
                </span>
                <label className="flex shrink-0 cursor-pointer items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={useSmartName}
                    onChange={(e) => setUseSmartName(e.target.checked)}
                  />
                  {t('add.smartNameUse')}
                </label>
              </div>
            )}

            {mediaItems && (
              <div className="mt-4">
                <div className="text-[13px] font-semibold">{t('dialog.mediaItems')}</div>
                <div className="mt-1 text-[12px] text-[var(--muted)]">
                  {t('dialog.mediaItemsHint', { n: mediaItems.length })}
                </div>
                <div className="mt-3 flex items-center gap-2 text-[13px]">
                  <button
                    className="btn btn-sm"
                    onClick={() =>
                      setSelectedMediaIds(new Set((dialogInfo?.mediaItems ?? []).map((m) => m.id)))
                    }
                  >
                    {t('dialog.selectAll')}
                  </button>
                  <button className="btn btn-sm" onClick={() => setSelectedMediaIds(new Set())}>
                    {t('dialog.selectNone')}
                  </button>
                  <span className="text-[var(--muted)]">
                    {t('dialog.selectedCount', {
                      n: selectedMediaIds.size,
                      total: mediaItems.length
                    })}
                  </span>
                </div>
                <div className="mt-2 max-h-[220px] space-y-1 overflow-y-auto pr-1">
                  {mediaItems.map((m) => (
                    <label
                      key={m.id}
                      className="flex cursor-pointer items-center gap-2 rounded-lg border border-[var(--border)] px-3 py-1.5 text-[13px]"
                    >
                      <input
                        type="checkbox"
                        checked={selectedMediaIds.has(m.id)}
                        onChange={(ev) => {
                          const next = new Set(selectedMediaIds)
                          if (ev.target.checked) next.add(m.id)
                          else next.delete(m.id)
                          setSelectedMediaIds(next)
                        }}
                      />
                      {m.thumbnail && (
                        <img
                          src={m.thumbnail}
                          alt=""
                          className="h-[36px] w-[64px] shrink-0 rounded object-cover"
                          onError={(e) => {
                            ;(e.target as HTMLImageElement).style.display = 'none'
                          }}
                        />
                      )}
                      <span className="min-w-0 flex-1 truncate" title={m.title}>
                        {m.title}
                      </span>
                      {m.duration !== null && (
                        <span className="shrink-0 tabular-nums text-[var(--muted)]">
                          {formatEta(m.duration)}
                        </span>
                      )}
                    </label>
                  ))}
                </div>
              </div>
            )}

            <div className="seg-tabs mt-4" role="tablist">
              <button
                className={`seg-tab ${tab === 'video' ? 'seg-tab-active' : ''}`}
                onClick={() => setTab('video')}
              >
                {t('dialog.video')}
              </button>
              <button
                className={`seg-tab ${tab === 'audio' ? 'seg-tab-active' : ''}`}
                onClick={() => setTab('audio')}
              >
                {t('dialog.audio')}
              </button>
            </div>

            {tab === 'video' && (
              <div className="mt-3 space-y-1.5">
                {rows.length === 0 && (
                  <div className="text-[13px] text-[var(--muted)]">{t('dialog.unknownSize')}</div>
                )}
                {rows.map((r) => (
                  <label
                    key={r.height}
                    className={`quality-row flex cursor-pointer items-center gap-2 rounded-lg border border-[var(--border)] px-3 py-2 text-[13px] ${
                      height === r.height ? 'quality-row-selected' : ''
                    } ${thumbnailOnly ? 'opacity-45' : ''}`}
                  >
                    <input
                      type="radio"
                      name="quality"
                      checked={height === r.height}
                      disabled={thumbnailOnly}
                      onChange={() => setHeightOverride(r.height)}
                    />
                    <span className="font-medium">{r.label}</span>
                    <span className="text-[var(--muted)]">MP4</span>
                    {r.height === defaultHeight && (
                      <span className="badge badge-downloading">{t('card.recommended')}</span>
                    )}
                    <span className="flex-1" />
                    <span className="tabular-nums text-[var(--muted)]">
                      {r.size ? `~${formatBytes(r.size)}` : t('dialog.unknownSize')}
                    </span>
                  </label>
                ))}
                <label className="mt-2 flex cursor-pointer items-center gap-2 text-[13px]">
                  <input
                    type="checkbox"
                    checked={clipEnabled}
                    disabled={thumbnailOnly || recordLive}
                    onChange={(e) => setClipEnabled(e.target.checked)}
                  />
                  {t('dialog.clip')}
                  {clipEnabled && (
                    <>
                      <input
                        className="input w-24 py-1"
                        value={clipStart}
                        placeholder={t('dialog.clipStart')}
                        onChange={(e) => setClipStart(e.target.value)}
                      />
                      <span className="text-[var(--muted)]">–</span>
                      <input
                        className="input w-24 py-1"
                        value={clipEnd}
                        placeholder={t('dialog.clipEnd')}
                        onChange={(e) => setClipEnd(e.target.value)}
                      />
                    </>
                  )}
                </label>
                {clipEnabled && !clipValid && (
                  <div className="text-[12px] text-[var(--danger)]">{t('dialog.clipInvalid')}</div>
                )}
                {clipEnabled && clipValid && clipDurationSec !== null && (
                  <div className="text-[12px] text-[var(--muted)]">
                    {t('dialog.clipDuration', { duration: formatEta(clipDurationSec) })}
                  </div>
                )}
                {/* v2.0: find the clip by what was said (Study mode only). */}
                {settings?.studyModeEnabled && dialogInfo && !thumbnailOnly && !recordLive && (
                  <div
                    className="mt-2 rounded border border-[var(--border)] p-2"
                    data-testid="dialog-study-clip"
                  >
                    <div className="text-[12px] font-medium">{t('dialog.studyFindMoment')}</div>
                    <div className="mt-1 flex gap-2">
                      <input
                        className="input flex-1 py-1"
                        value={studyQuery}
                        placeholder={t('dialog.studyQueryPlaceholder')}
                        onChange={(e) => setStudyQuery(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault()
                            void runStudySearch()
                          }
                        }}
                      />
                      <button
                        type="button"
                        className="btn btn-small"
                        disabled={studySearchBusy || !studyQuery.trim()}
                        onClick={() => void runStudySearch()}
                      >
                        {studySearchBusy ? t('study.searching') : t('study.searchTranscript')}
                      </button>
                    </div>
                    {studySearchError && (
                      <div className="mt-1 text-[12px] text-[var(--danger)]">
                        {studySearchError === 'no-transcript'
                          ? t('study.noTranscript')
                          : t('study.error.unknown')}
                      </div>
                    )}
                    {studyMatches.length > 0 && (
                      <div className="mt-1 max-h-[140px] space-y-1 overflow-y-auto">
                        {studyMatches.map((m) => (
                          <button
                            key={m.cueIndex}
                            type="button"
                            className="flex w-full items-start gap-2 rounded px-1 py-1 text-left text-[12px] hover:bg-[var(--surface-2)]"
                            onClick={() => {
                              const pad = settings?.studyClipPaddingSec ?? 5
                              const start = Math.max(0, Math.floor(m.start - pad))
                              const end = Math.ceil(m.end + pad)
                              setClipEnabled(true)
                              setClipStart(String(start))
                              setClipEnd(String(end))
                            }}
                          >
                            <span className="shrink-0 tabular-nums text-[var(--muted)]">
                              {formatEta(Math.floor(m.start))}
                            </span>
                            <span className="min-w-0 flex-1">{m.text}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
                <label className="mt-2 flex cursor-pointer items-center gap-2 text-[13px]">
                  <input
                    type="checkbox"
                    checked={embedMetadata}
                    onChange={(e) => setEmbedMetadata(e.target.checked)}
                  />
                  {t('dialog.embedMetadata')}
                </label>
                <label className="mt-2 flex cursor-pointer items-center gap-2 text-[13px]">
                  <input
                    type="checkbox"
                    checked={subtitles}
                    disabled={thumbnailOnly}
                    onChange={(e) => setSubtitles(e.target.checked)}
                  />
                  {t('dialog.subtitles')}
                  {subtitles && (
                    <select
                      className="input w-24 py-1"
                      value={subLang}
                      onChange={(e) => setSubLang(e.target.value)}
                    >
                      {SUB_LANGS.map((l) => (
                        <option key={l} value={l}>
                          {l}
                        </option>
                      ))}
                    </select>
                  )}
                </label>
                {subtitles && !subsAvailable && (
                  <div className="text-[12px] text-[var(--muted)]">{t('dialog.noSubtitles')}</div>
                )}
                {subtitles && autoSubPicked && (
                  <div className="text-[12px] text-[var(--muted)]">
                    {t('dialog.autoSubtitlesNote')}
                  </div>
                )}
                {subtitles && subsAvailable && (
                  <div className="flex flex-wrap items-center gap-2 text-[13px]">
                    <span className="text-[var(--muted)]">{t('dialog.subtitleMode')}</span>
                    <select
                      className="input w-40 py-1"
                      value={subMode}
                      onChange={(e) => setSubMode(e.target.value as 'embed' | 'file' | 'both')}
                    >
                      <option value="embed">{t('dialog.subtitleModeEmbed')}</option>
                      <option value="file">{t('dialog.subtitleModeFile')}</option>
                      <option value="both">{t('dialog.subtitleModeBoth')}</option>
                    </select>
                    {hasAuto && (
                      <label className="flex cursor-pointer items-center gap-1.5">
                        <input
                          type="checkbox"
                          checked={autoSubs}
                          onChange={(e) => setAutoSubs(e.target.checked)}
                        />
                        {t('dialog.autoSubs')}
                      </label>
                    )}
                  </div>
                )}
                <label className="flex cursor-pointer items-center gap-2 text-[13px]">
                  <input
                    type="checkbox"
                    checked={embedThumbnail}
                    disabled={recordLive}
                    onChange={(e) => setEmbedThumbnail(e.target.checked)}
                  />
                  {t('dialog.embedThumbnail')}
                </label>
                <label className="flex cursor-pointer items-center gap-2 text-[13px]">
                  <input
                    type="checkbox"
                    checked={thumbnailOnly}
                    onChange={(e) => setThumbnailOnly(e.target.checked)}
                  />
                  {t('dialog.thumbnailOnly')}
                </label>
                {thumbnailOnly && (
                  <div className="text-[12px] text-[var(--muted)]">
                    {t('dialog.thumbnailOnlyHint')}
                  </div>
                )}
              </div>
            )}

            {tab === 'audio' && (
              <div className="mt-3 space-y-1.5">
                {BITRATES.map((b) => (
                  <label
                    key={b}
                    className={`quality-row flex cursor-pointer items-center gap-2 rounded-lg border border-[var(--border)] px-3 py-2 text-[13px] ${
                      bitrate === b ? 'quality-row-selected' : ''
                    }`}
                  >
                    <input
                      type="radio"
                      name="bitrate"
                      checked={bitrate === b}
                      onChange={() => setBitrate(b)}
                    />
                    <span className="font-medium">{b} kbps</span>
                    <span className="text-[var(--muted)]">MP3</span>
                  </label>
                ))}
                <label className="mt-2 flex cursor-pointer items-center gap-2 text-[13px]">
                  <input
                    type="checkbox"
                    checked={embedMetadata}
                    onChange={(e) => setEmbedMetadata(e.target.checked)}
                  />
                  {t('dialog.embedMetadata')}
                </label>
                <label className="flex cursor-pointer items-center gap-2 text-[13px]">
                  <input
                    type="checkbox"
                    checked={embedThumbnail}
                    onChange={(e) => setEmbedThumbnail(e.target.checked)}
                  />
                  {t('dialog.embedThumbnail')}
                </label>
              </div>
            )}

            <div className="mt-4 flex items-center gap-2 text-[13px]">
              <span className="inline-flex shrink-0 items-center gap-1.5 text-[var(--muted)]">
                <IconFolder size={14} />
                {t('dialog.saveTo')}:
              </span>
              <span className="min-w-0 flex-1 truncate" title={savePath}>
                {savePath}
              </span>
              <button className="btn btn-sm shrink-0" onClick={() => void pickSaveDir()}>
                {t('dialog.change')}
              </button>
            </div>
          </div>
        )}

        {dialogPlaylist && !dialogLoading && (
          <div className="mt-4">
            <div
              className="line-clamp-2 text-[15px] font-semibold leading-snug"
              title={dialogPlaylist.title}
            >
              {dialogPlaylist.title}
            </div>
            <div className="mt-1 text-[12px] text-[var(--muted)]">
              {dialogPlaylist.uploader ? `${dialogPlaylist.uploader}  ·  ` : ''}
              {t('dialog.playlistVideos', { n: dialogPlaylist.entries.length })}
            </div>
            <div className="mt-3 flex items-center gap-2 text-[13px]">
              <button
                className="btn btn-sm"
                onClick={() => setSelectedIds(new Set(dialogPlaylist.entries.map((e) => e.id)))}
              >
                {t('dialog.selectAll')}
              </button>
              <button className="btn btn-sm" onClick={() => setSelectedIds(new Set())}>
                {t('dialog.selectNone')}
              </button>
              <span className="text-[var(--muted)]">
                {t('dialog.selectedCount', {
                  n: selectedIds.size,
                  total: dialogPlaylist.entries.length
                })}
              </span>
            </div>
            {ruleBar(applyRuleToPlaylist)}
            {settings?.aiRulesEnabled && (
              <div className="mt-1 text-[11px] text-[var(--muted)]">
                {t('dialog.rulePlaylistNote')}
              </div>
            )}
            <div className="mt-2 max-h-[220px] space-y-1 overflow-y-auto pr-1">
              {dialogPlaylist.entries.map((e) => {
                const verdict = ruleVerdicts[e.id]
                return (
                  <label
                    key={e.id}
                    className="flex cursor-pointer items-center gap-2 rounded-lg border border-[var(--border)] px-3 py-1.5 text-[13px]"
                  >
                    <input
                      type="checkbox"
                      checked={selectedIds.has(e.id)}
                      onChange={(ev) => {
                        const next = new Set(selectedIds)
                        if (ev.target.checked) next.add(e.id)
                        else next.delete(e.id)
                        setSelectedIds(next)
                      }}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate" title={e.title}>
                        {e.title}
                      </span>
                      {verdict && !verdict.match && (
                        <span className="block text-[11px] text-[var(--warning)]">
                          {t('dialog.ruleExcluded')}: {verdict.reasons.map((r) => t(r)).join(' · ')}
                        </span>
                      )}
                    </span>
                    {e.duration !== null && (
                      <span className="shrink-0 tabular-nums text-[var(--muted)]">
                        {formatEta(e.duration)}
                      </span>
                    )}
                  </label>
                )
              })}
            </div>

            <div className="seg-tabs mt-4" role="tablist">
              <button
                className={`seg-tab ${tab === 'video' ? 'seg-tab-active' : ''}`}
                onClick={() => setTab('video')}
              >
                {t('dialog.video')}
              </button>
              <button
                className={`seg-tab ${tab === 'audio' ? 'seg-tab-active' : ''}`}
                onClick={() => setTab('audio')}
              >
                {t('dialog.audio')}
              </button>
            </div>

            {tab === 'video' && (
              <div className="mt-3 space-y-1.5">
                {HEIGHTS.map((h) => (
                  <label
                    key={h}
                    className={`quality-row flex cursor-pointer items-center gap-2 rounded-lg border border-[var(--border)] px-3 py-2 text-[13px] ${
                      height === h ? 'quality-row-selected' : ''
                    }`}
                  >
                    <input
                      type="radio"
                      name="playlist-quality"
                      checked={height === h}
                      onChange={() => setHeightOverride(h)}
                    />
                    <span className="font-medium">{h}p</span>
                    <span className="text-[var(--muted)]">MP4</span>
                    {h === defaultHeight && (
                      <span className="badge badge-downloading">{t('card.recommended')}</span>
                    )}
                  </label>
                ))}
                <label className="mt-2 flex cursor-pointer items-center gap-2 text-[13px]">
                  <input
                    type="checkbox"
                    checked={embedMetadata}
                    onChange={(e) => setEmbedMetadata(e.target.checked)}
                  />
                  {t('dialog.embedMetadata')}
                </label>
              </div>
            )}

            {tab === 'audio' && (
              <div className="mt-3 space-y-1.5">
                {BITRATES.map((b) => (
                  <label
                    key={b}
                    className={`quality-row flex cursor-pointer items-center gap-2 rounded-lg border border-[var(--border)] px-3 py-2 text-[13px] ${
                      bitrate === b ? 'quality-row-selected' : ''
                    }`}
                  >
                    <input
                      type="radio"
                      name="playlist-bitrate"
                      checked={bitrate === b}
                      onChange={() => setBitrate(b)}
                    />
                    <span className="font-medium">{b} kbps</span>
                    <span className="text-[var(--muted)]">MP3</span>
                  </label>
                ))}
              </div>
            )}

            <div className="mt-4 flex items-center gap-2 text-[13px]">
              <span className="inline-flex shrink-0 items-center gap-1.5 text-[var(--muted)]">
                <IconFolder size={14} />
                {t('dialog.saveTo')}:
              </span>
              <span className="min-w-0 flex-1 truncate" title={savePath}>
                {savePath}
              </span>
              <button className="btn btn-sm shrink-0" onClick={() => void pickSaveDir()}>
                {t('dialog.change')}
              </button>
            </div>

            {/* v2.0: Study-pack course add (Study mode only). */}
            {settings?.studyModeEnabled && tab === 'video' && (
              <div
                className="mt-3 rounded-lg border border-[var(--accent)] bg-[var(--surface-2)] p-2.5"
                data-testid="dialog-study-course"
              >
                <div className="flex items-center gap-2">
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">{t('dialog.studyAsCourse')}</span>
                    <span className="block text-[12px] text-[var(--muted)]">
                      {t('dialog.studyAsCourseHint')}
                    </span>
                  </span>
                  <button
                    type="button"
                    className="btn btn-small shrink-0"
                    disabled={busy || selectedIds.size === 0}
                    onClick={() => void submitAsCourse()}
                  >
                    {t('dialog.studyAddCourse', { n: selectedIds.size })}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {dialogTorrent && !dialogLoading && (
          <div className="mt-4 space-y-2 text-[13px]">
            <div className="truncate font-medium" title={dialogTorrent.name}>
              {dialogTorrent.name}
            </div>
            {dialogTorrent.fileCount !== undefined && dialogTorrent.totalBytes !== undefined && (
              <div className="text-[var(--muted)] tabular-nums">
                {t('dialog.torrentMeta', {
                  files: dialogTorrent.fileCount,
                  size: formatBytes(dialogTorrent.totalBytes)
                })}
              </div>
            )}
            <div className="text-[var(--muted)]">{t('dialog.torrentNote')}</div>
          </div>
        )}

        {dialogPlainFile && !dialogLoading && (
          <div className="mt-4 space-y-1 text-[13px]">
            <div className="truncate font-medium" title={dialogPlainFile.filename}>
              {dialogPlainFile.filename}
            </div>
            <div className="text-[var(--muted)]">
              {dialogPlainFile.size ? formatBytes(dialogPlainFile.size) : t('dialog.unknownSize')}
              {dialogPlainFile.contentType ? `  ·  ${dialogPlainFile.contentType}` : ''}
            </div>
            {lanOffer && (
              <label
                className="mt-2 flex cursor-pointer items-center gap-2 rounded-lg border border-[var(--accent)] bg-[var(--surface-2)] p-2.5"
                data-testid="lan-offer-chip"
              >
                <input
                  type="checkbox"
                  checked={useLan}
                  onChange={(e) => setUseLan(e.target.checked)}
                />
                <span>
                  <span className="font-medium">{t('lan.available')}</span>
                  <span className="block text-[12px] text-[var(--muted)]">
                    {t('lan.availableHint', { name: lanOffer.peerName })}
                  </span>
                </span>
              </label>
            )}
            <div className="flex items-center gap-2 pt-1">
              <span className="inline-flex shrink-0 items-center gap-1.5 text-[var(--muted)]">
                <IconFolder size={14} />
                {t('dialog.saveTo')}:
              </span>
              <span className="min-w-0 flex-1 truncate" title={savePath}>
                {savePath}
              </span>
              <button className="btn btn-sm shrink-0" onClick={() => void pickSaveDir()}>
                {t('dialog.change')}
              </button>
            </div>
          </div>
        )}

        {submitError && (
          <div className="mt-3 text-[13px] text-[var(--danger)]">{t(errorKey(submitError))}</div>
        )}
        {submitDetail && <div className="mt-1 text-[11px] text-[var(--muted)]">{submitDetail}</div>}

        {duplicate && (
          <div className="mt-4 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] p-3">
            <div className="text-[13px] font-semibold">{t('add.duplicateTitle')}</div>
            <div className="mt-1 text-[13px] text-[var(--muted)]">
              {duplicate.existingName ?? ''}
              {duplicate.existingSize ? `  ·  ${formatBytes(duplicate.existingSize)}` : ''}
              {duplicate.existingCompletedAt
                ? `  ·  ${new Date(duplicate.existingCompletedAt).toLocaleDateString()}`
                : ''}
            </div>
            <div className="mt-1 text-[12px] text-[var(--muted)]">
              {duplicate.kind === 'url'
                ? t('add.duplicateUrl')
                : duplicate.kind === 'remote'
                  ? t('add.duplicateRemote')
                  : t('add.duplicateFile')}
            </div>
            <div className="mt-3 flex gap-2">
              <button
                className="btn btn-sm btn-primary"
                onClick={() => resolveDuplicate('redownload')}
              >
                {t('add.duplicateRedownload')}
              </button>
              <button className="btn btn-sm" onClick={() => resolveDuplicate('keep-both')}>
                {t('add.duplicateKeepBoth')}
              </button>
              <button className="btn btn-sm btn-ghost" onClick={() => resolveDuplicate('skip')}>
                {t('add.duplicateSkip')}
              </button>
              {(duplicate.existingId || duplicate.existingName) && (
                <button className="btn btn-sm btn-ghost" onClick={() => void openDuplicateFolder()}>
                  {t('add.duplicateOpenFolder')}
                </button>
              )}
            </div>
          </div>
        )}

        <div className="mt-5 flex justify-end gap-2">
          <button className="btn" onClick={closeDialog}>
            {t('dialog.cancel')}
          </button>
          <button
            className="btn btn-primary"
            disabled={submitDisabled}
            onClick={() => void submit()}
          >
            {busy
              ? t('add.adding')
              : mode === 'batch'
                ? t('dialog.batchDownloadAll', { n: readyCount })
                : isLive && recordLive
                  ? t('dialog.liveRecordButton')
                  : t('dialog.download')}
          </button>
        </div>
      </div>
    </div>
  )
}
