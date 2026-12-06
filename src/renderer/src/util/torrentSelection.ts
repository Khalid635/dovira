/**
 * v1.7: torrent file-selection dialog helpers (renderer side).
 * Pure functions — folder tree building, checkbox state, byte totals.
 * The main process keeps its own copy of the aria2 mapping
 * (src/main/util/torrent.ts); the shapes here mirror its types.
 */
import type { TorrentFileInfo, TorrentPriority } from '../../../main/types'

export interface TorrentTreeNode {
  name: string
  path: string
  index: number | null
  length: number
  children: TorrentTreeNode[]
}

export function buildTorrentTree(files: TorrentFileInfo[]): TorrentTreeNode {
  const root: TorrentTreeNode = { name: '', path: '', index: null, length: 0, children: [] }
  const folders = new Map<string, TorrentTreeNode>([['', root]])
  for (const f of files) {
    const parts = f.path.split('/').filter(Boolean)
    let parent = root
    let acc = ''
    parts.forEach((part, depth) => {
      acc = acc ? `${acc}/${part}` : part
      if (depth === parts.length - 1) {
        parent.children.push({ name: part, path: acc, index: f.index, length: f.length, children: [] })
      } else {
        let node = folders.get(acc)
        if (!node) {
          node = { name: part, path: acc, index: null, length: 0, children: [] }
          folders.set(acc, node)
          parent.children.push(node)
        }
        parent = node
      }
    })
  }
  const sum = (n: TorrentTreeNode): number => {
    n.length = n.index !== null ? n.length : n.children.reduce((a, c) => a + sum(c), 0)
    return n.length
  }
  sum(root)
  return root
}

export function treeIndexes(node: TorrentTreeNode): number[] {
  if (node.index !== null) return [node.index]
  return node.children.flatMap(treeIndexes)
}

export type CheckState = 'all' | 'some' | 'none'

export function nodeCheckState(node: TorrentTreeNode, selected: ReadonlySet<number>): CheckState {
  const idx = treeIndexes(node)
  const on = idx.filter((i) => selected.has(i)).length
  if (on === 0) return 'none'
  return on === idx.length ? 'all' : 'some'
}

export function toggleIndexes(
  selected: ReadonlySet<number>,
  indexes: number[],
  on: boolean
): Set<number> {
  const next = new Set(selected)
  for (const i of indexes) {
    if (on) next.add(i)
    else next.delete(i)
  }
  return next
}

export function selectedBytes(files: TorrentFileInfo[], selected: ReadonlySet<number>): number {
  return files.reduce((a, f) => a + (selected.has(f.index) ? f.length : 0), 0)
}

const VIDEO_EXTS = new Set(['mp4', 'm4v', 'mkv', 'webm', 'mov', 'avi', 'ts', 'm2ts', 'wmv', 'flv'])

export function videoFileIndexes(files: TorrentFileInfo[]): number[] {
  return files
    .filter((f) => VIDEO_EXTS.has(f.path.split('.').pop()?.toLowerCase() ?? ''))
    .map((f) => f.index)
}

export function cyclePriority(
  priorities: Record<string, TorrentPriority>,
  index: number
): Record<string, TorrentPriority> {
  const next = { ...priorities }
  if (next[String(index)] === 'high') delete next[String(index)]
  else next[String(index)] = 'high'
  return next
}
