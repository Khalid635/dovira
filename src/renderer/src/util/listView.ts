/**
 * v1.5: the home list pipeline - status/kind filter, then category
 * filter, then sort. Pure and unit-tested; App renders whatever this
 * returns, and the virtual window slices it.
 */
import type { DownloadInfo } from '../../../main/types.ts'
import { filterByCategory, type CategoryFilter } from './categories.ts'

export type ListFilter =
  'all' | 'downloading' | 'queued' | 'completed' | 'video' | 'audio' | 'files'
export type SortMode = 'queue' | 'newest' | 'name' | 'size'

export function applyListFilter(downloads: DownloadInfo[], filter: ListFilter): DownloadInfo[] {
  switch (filter) {
    case 'downloading':
      // The toolbar's "Downloading" segment is the whole in-progress
      // family: active, fetching, processing, waiting and paused.
      return downloads.filter((d) =>
        ['downloading', 'fetching_info', 'processing', 'queued', 'paused'].includes(d.status)
      )
    case 'queued':
      return downloads.filter((d) => d.status === 'queued' || d.status === 'paused')
    case 'completed':
      return downloads.filter((d) => d.status === 'completed')
    case 'video':
      return downloads.filter((d) => d.kind === 'video')
    case 'audio':
      return downloads.filter((d) => d.kind === 'audio')
    case 'files':
      return downloads.filter((d) => d.kind === 'file')
    default:
      return downloads
  }
}

export function sortDownloads(downloads: DownloadInfo[], mode: SortMode): DownloadInfo[] {
  const byMode = (a: DownloadInfo, b: DownloadInfo): number => {
    switch (mode) {
      case 'newest':
        return b.createdAt - a.createdAt
      case 'name':
        return a.filename.localeCompare(b.filename)
      case 'size':
        return b.totalBytes - a.totalBytes
      default:
        return a.sortOrder - b.sortOrder
    }
  }
  // Pinned rows always lead, whatever the sort mode (v1.4 behavior kept).
  return [...downloads].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
    return byMode(a, b)
  })
}

export function visibleDownloads(
  downloads: DownloadInfo[],
  filter: ListFilter,
  category: CategoryFilter,
  sort: SortMode
): DownloadInfo[] {
  return sortDownloads(filterByCategory(applyListFilter(downloads, filter), category), sort)
}
