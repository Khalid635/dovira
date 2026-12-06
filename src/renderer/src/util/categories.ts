/**
 * v1.5: renderer-side category helpers. The backend persists a category
 * on every row (migration v6 + queue assignment); this module mirrors the
 * known set for the filter UI and falls back to a filename guess for rows
 * that somehow arrive without one.
 */
import type { DownloadCategory, DownloadInfo, Settings } from '../../../main/types.ts'

export const CATEGORY_LIST: DownloadCategory[] = [
  'Video',
  'Music',
  'Documents',
  'Archives',
  'Programs',
  'Images',
  'Others'
]

export type CategoryFilter = 'all' | DownloadCategory

const EXT_CATEGORY: Record<string, DownloadCategory> = {
  mp4: 'Video',
  mkv: 'Video',
  webm: 'Video',
  mov: 'Video',
  avi: 'Video',
  m4v: 'Video',
  mp3: 'Music',
  m4a: 'Music',
  wav: 'Music',
  flac: 'Music',
  ogg: 'Music',
  opus: 'Music',
  pdf: 'Documents',
  doc: 'Documents',
  docx: 'Documents',
  xls: 'Documents',
  xlsx: 'Documents',
  ppt: 'Documents',
  pptx: 'Documents',
  txt: 'Documents',
  md: 'Documents',
  epub: 'Documents',
  zip: 'Archives',
  rar: 'Archives',
  '7z': 'Archives',
  tar: 'Archives',
  gz: 'Archives',
  exe: 'Programs',
  msi: 'Programs',
  dmg: 'Programs',
  apk: 'Programs',
  deb: 'Programs',
  png: 'Images',
  jpg: 'Images',
  jpeg: 'Images',
  gif: 'Images',
  webp: 'Images',
  svg: 'Images'
}

/** The row's category, with a filename/kind fallback for safety. */
export function categoryOf(
  d: Pick<DownloadInfo, 'category' | 'filename' | 'kind'>
): DownloadCategory {
  if (d.category && CATEGORY_LIST.includes(d.category)) return d.category
  if (d.kind === 'audio') return 'Music'
  if (d.kind === 'video') return 'Video'
  const ext = d.filename.toLowerCase().split('.').pop() ?? ''
  return EXT_CATEGORY[ext] ?? 'Others'
}

/** Guess a category for a batch-draft line before it is queued. */
export function guessCategory(
  filename: string,
  kind: 'file' | 'video' | 'audio'
): DownloadCategory {
  if (kind === 'audio') return 'Music'
  if (kind === 'video') return 'Video'
  const ext = filename.toLowerCase().split('.').pop() ?? ''
  return EXT_CATEGORY[ext] ?? 'Others'
}

export function filterByCategory<T extends Pick<DownloadInfo, 'category' | 'filename' | 'kind'>>(
  downloads: T[],
  filter: CategoryFilter
): T[] {
  if (filter === 'all') return downloads
  return downloads.filter((d) => categoryOf(d) === filter)
}

/** Per-category row counts for the sidebar / toolbar. */
export function categoryCounts(
  downloads: Pick<DownloadInfo, 'category' | 'filename' | 'kind'>[]
): Record<DownloadCategory, number> {
  const counts = Object.fromEntries(CATEGORY_LIST.map((c) => [c, 0])) as Record<
    DownloadCategory,
    number
  >
  for (const d of downloads) counts[categoryOf(d)]++
  return counts
}

/** The folder a category lands in, for draft-card display. */
export function folderForCategory(settings: Settings, category: DownloadCategory): string {
  const sep = settings.downloadDir.includes('\\') ? '\\' : '/'
  const folder = settings.organizerFolders[category] ?? category
  return `${settings.downloadDir.replace(/[\\/]+$/, '')}${sep}${folder}`
}
