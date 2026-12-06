/**
 * v1.7: torrent metadata parsing + file-selection helpers.
 *
 * Pure functions only (no Electron, no fs) so the bencode parser and the
 * selection/priority mapping can be unit-tested with plain Node. The
 * parser is intentionally small: it understands the bencode subset a
 * .torrent file uses (dict/list/int/byte-string) and extracts exactly
 * what the file-selection dialog needs — name, piece geometry, and the
 * file list with aria2's 1-based indexes.
 */
import { createHash } from 'node:crypto'

export interface TorrentFileInfo {
  /** aria2 file index (1-based) — used by --select-file. */
  index: number
  /** Path inside the torrent (forward slashes), e.g. "Show/S01E01.mkv". */
  path: string
  length: number
  /** Bytes already downloaded (runtime; 0 in fresh metadata). */
  completedLength: number
}

export interface TorrentMetadata {
  name: string
  infoHash: string
  pieceLength: number
  totalBytes: number
  files: TorrentFileInfo[]
  trackers: string[]
}

export type TorrentPriority = 'normal' | 'high'

export interface TorrentSelection {
  /** 1-based aria2 indexes the user chose to download. */
  selected: number[]
  /** Per-index priority; missing = 'normal'. */
  priorities: Record<string, TorrentPriority>
  /** True once staged high-priority fetching widened to every selected file. */
  expanded: boolean
}

type BValue = number | Uint8Array | BValue[] | Map<string, BValue>

class BencodeReader {
  private pos = 0
  // No parameter properties — Node's strip-only test runner cannot parse them.
  private bytes: Uint8Array
  constructor(bytes: Uint8Array) {
    this.bytes = bytes
  }

  read(): BValue {
    const v = this.value()
    return v
  }

  private value(): BValue {
    const b = this.bytes[this.pos]
    if (b === 0x69) return this.integer() // i
    if (b === 0x6c) return this.list() // l
    if (b === 0x64) return this.dict() // d
    if (b >= 0x30 && b <= 0x39) return this.bytes_()
    throw new Error(`invalid bencode at ${this.pos}`)
  }

  private integer(): number {
    this.pos++ // i
    const end = this.bytes.indexOf(0x65, this.pos) // e
    if (end < 0) throw new Error('unterminated bencode integer')
    const text = Buffer.from(this.bytes.subarray(this.pos, end)).toString('ascii')
    this.pos = end + 1
    const n = Number(text)
    if (!Number.isFinite(n)) throw new Error('invalid bencode integer')
    return n
  }

  private bytes_(): Uint8Array {
    const colon = this.bytes.indexOf(0x3a, this.pos) // :
    if (colon < 0) throw new Error('invalid bencode string')
    const len = Number(Buffer.from(this.bytes.subarray(this.pos, colon)).toString('ascii'))
    if (!Number.isInteger(len) || len < 0) throw new Error('invalid bencode string length')
    const start = colon + 1
    const end = start + len
    if (end > this.bytes.length) throw new Error('truncated bencode string')
    this.pos = end
    return this.bytes.subarray(start, end)
  }

  private list(): BValue[] {
    this.pos++ // l
    const out: BValue[] = []
    while (this.bytes[this.pos] !== 0x65) {
      if (this.pos >= this.bytes.length) throw new Error('unterminated bencode list')
      out.push(this.value())
    }
    this.pos++ // e
    return out
  }

  private dict(): Map<string, BValue> {
    this.pos++ // d
    const out = new Map<string, BValue>()
    while (this.bytes[this.pos] !== 0x65) {
      if (this.pos >= this.bytes.length) throw new Error('unterminated bencode dict')
      const keyBytes = this.bytes_()
      const key = Buffer.from(keyBytes).toString('utf-8')
      out.set(key, this.value())
    }
    this.pos++ // e
    return out
  }
}

function asText(v: BValue | undefined): string {
  if (v instanceof Uint8Array) return Buffer.from(v).toString('utf-8')
  return ''
}

function asNumber(v: BValue | undefined): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0
}

/** Byte range of the top-level `info` dict — the infohash is its SHA-1. */
function infoDictRange(bytes: Uint8Array): { start: number; end: number } | null {
  // Top-level dict: d ... 4:info <value> ... e. Scan keys at depth 1.
  if (bytes[0] !== 0x64) return null
  let pos = 1
  const readStr = (): { start: number; end: number; text: string } => {
    const colon = bytes.indexOf(0x3a, pos)
    const len = Number(Buffer.from(bytes.subarray(pos, colon)).toString('ascii'))
    const start = colon + 1
    pos = start + len
    return { start, end: pos, text: Buffer.from(bytes.subarray(start, pos)).toString('utf-8') }
  }
  const skipValue = (): { start: number; end: number } => {
    const start = pos
    const b = bytes[pos]
    if (b === 0x69) {
      pos = bytes.indexOf(0x65, pos) + 1
    } else if (b === 0x6c || b === 0x64) {
      pos++
      while (bytes[pos] !== 0x65) {
        if (b === 0x64) readStr()
        skipValue()
      }
      pos++
    } else {
      readStr()
    }
    return { start, end: pos }
  }
  while (pos < bytes.length && bytes[pos] !== 0x65) {
    const key = readStr()
    const range = skipValue()
    if (key.text === 'info') return range
  }
  return null
}

/** Parse .torrent bytes into the metadata the selection dialog needs. */
export function parseTorrentMetadata(bytes: Uint8Array): TorrentMetadata {
  const root = new BencodeReader(bytes).read()
  if (!(root instanceof Map)) throw new Error('torrent root is not a dict')
  const info = root.get('info')
  if (!(info instanceof Map)) throw new Error('torrent has no info dict')
  const name = asText(info.get('name.utf-8')) || asText(info.get('name')) || 'torrent'
  const pieceLength = asNumber(info.get('piece length'))
  if (pieceLength <= 0) throw new Error('torrent has no piece length')
  const files: TorrentFileInfo[] = []
  const fileList = info.get('files')
  if (Array.isArray(fileList)) {
    fileList.forEach((entry, i) => {
      if (!(entry instanceof Map)) return
      const length = asNumber(entry.get('length'))
      const pathParts = entry.get('path.utf-8') ?? entry.get('path')
      const parts = Array.isArray(pathParts) ? pathParts.map((p) => asText(p)) : []
      const rel = parts.filter(Boolean).join('/')
      files.push({
        index: i + 1,
        path: rel ? `${name}/${rel}` : `${name}/file-${i + 1}`,
        length,
        completedLength: 0
      })
    })
  } else {
    files.push({ index: 1, path: name, length: asNumber(info.get('length')), completedLength: 0 })
  }
  const trackers: string[] = []
  const announce = asText(root.get('announce'))
  if (announce) trackers.push(announce)
  const announceList = root.get('announce-list')
  if (Array.isArray(announceList)) {
    for (const tier of announceList) {
      if (Array.isArray(tier)) for (const t of tier) trackers.push(asText(t))
      else trackers.push(asText(tier))
    }
  }
  if (files.length === 0 || files.reduce((a, f) => a + f.length, 0) <= 0) {
    throw new Error('torrent has no files')
  }
  const range = infoDictRange(bytes)
  const infoHash = range
    ? createHash('sha1').update(bytes.subarray(range.start, range.end)).digest('hex')
    : ''
  return {
    name,
    infoHash,
    pieceLength,
    totalBytes: files.reduce((a, f) => a + f.length, 0),
    files,
    trackers: [...new Set(trackers.filter(Boolean))]
  }
}

/** Every file selected, all normal priority — the "start immediately" shape. */
export function fullSelection(files: TorrentFileInfo[]): TorrentSelection {
  return { selected: files.map((f) => f.index), priorities: {}, expanded: true }
}

/** Sanitize a selection coming from the renderer/DB against the file list. */
export function normalizeSelection(
  files: TorrentFileInfo[],
  selected: number[],
  priorities: Record<string, TorrentPriority> = {}
): TorrentSelection {
  const valid = new Set(files.map((f) => f.index))
  const sel = [...new Set(selected.filter((i) => valid.has(i)))].sort((a, b) => a - b)
  const pri: Record<string, TorrentPriority> = {}
  for (const i of sel) if (priorities[String(i)] === 'high') pri[String(i)] = 'high'
  const hasHigh = Object.keys(pri).length > 0
  const hasNormal = sel.some((i) => pri[String(i)] !== 'high')
  return { selected: sel, priorities: pri, expanded: !(hasHigh && hasNormal) }
}

/**
 * aria2 options for a selection. aria2 has no per-file priority knob, so
 * priority is staged: while unexpanded, only the high-priority files are
 * selected (they fetch first, with head/tail pieces prioritized for
 * preview); the poller widens select-file once they complete.
 */
export function torrentSelectOptions(sel: TorrentSelection): Record<string, string> {
  if (sel.selected.length === 0) return {}
  const high = sel.selected.filter((i) => sel.priorities[String(i)] === 'high')
  const active = sel.expanded || high.length === 0 ? sel.selected : high
  const opts: Record<string, string> = { 'select-file': active.join(',') }
  if (high.length > 0) opts['bt-prioritize-piece'] = 'head,tail'
  return opts
}

/**
 * Should the staged selection widen now? True when every high-priority
 * file is fully downloaded (per aria2's per-file completedLength).
 */
export function shouldExpandSelection(sel: TorrentSelection, files: TorrentFileInfo[]): boolean {
  if (sel.expanded) return false
  const high = sel.selected.filter((i) => sel.priorities[String(i)] === 'high')
  if (high.length === 0) return true
  const byIndex = new Map(files.map((f) => [f.index, f]))
  return high.every((i) => {
    const f = byIndex.get(i)
    return f !== undefined && f.length > 0 && f.completedLength >= f.length
  })
}

/** Total bytes the current selection will fetch. */
export function selectedBytes(files: TorrentFileInfo[], selected: number[]): number {
  const sel = new Set(selected)
  return files.reduce((a, f) => a + (sel.has(f.index) ? f.length : 0), 0)
}

const VIDEO_EXTS = new Set(['mp4', 'm4v', 'mkv', 'webm', 'mov', 'avi', 'ts', 'm2ts', 'wmv', 'flv'])

/** Indexes of video files — the dialog's "videos only" quick-select. */
export function videoFileIndexes(files: TorrentFileInfo[]): number[] {
  return files
    .filter((f) => VIDEO_EXTS.has(f.path.split('.').pop()?.toLowerCase() ?? ''))
    .map((f) => f.index)
}

export interface TorrentTreeNode {
  name: string
  /** Full torrent-relative path ('' for the root). */
  path: string
  /** File index for leaves; null for folders. */
  index: number | null
  length: number
  children: TorrentTreeNode[]
}

/** Build a folder tree from flat torrent paths for the selection dialog. */
export function buildTorrentTree(files: TorrentFileInfo[]): TorrentTreeNode {
  const root: TorrentTreeNode = { name: '', path: '', index: null, length: 0, children: [] }
  const folders = new Map<string, TorrentTreeNode>([['', root]])
  for (const f of files) {
    const parts = f.path.split('/').filter(Boolean)
    let parent = root
    let acc = ''
    parts.forEach((part, depth) => {
      acc = acc ? `${acc}/${part}` : part
      const isLeaf = depth === parts.length - 1
      if (isLeaf) {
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

/** All file indexes under a tree node (folder checkbox toggling). */
export function treeIndexes(node: TorrentTreeNode): number[] {
  if (node.index !== null) return [node.index]
  return node.children.flatMap(treeIndexes)
}
