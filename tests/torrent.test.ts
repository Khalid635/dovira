import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  fullSelection,
  normalizeSelection,
  parseTorrentMetadata,
  selectedBytes,
  shouldExpandSelection,
  torrentSelectOptions,
  videoFileIndexes
} from '../src/main/util/torrent.ts'
import {
  buildTorrentTree,
  cyclePriority,
  nodeCheckState,
  selectedBytes as rendererSelectedBytes,
  toggleIndexes,
  treeIndexes,
  videoFileIndexes as rendererVideoIndexes
} from '../src/renderer/src/util/torrentSelection.ts'

// --- minimal bencode writer (test fixture builder) -------------------

type Benc = string | number | Buffer | Benc[] | { [k: string]: Benc }

function benc(v: Benc): Buffer {
  if (typeof v === 'number') return Buffer.from(`i${v}e`)
  if (typeof v === 'string') {
    const b = Buffer.from(v)
    return Buffer.concat([Buffer.from(`${b.length}:`), b])
  }
  if (Buffer.isBuffer(v)) return Buffer.concat([Buffer.from(`${v.length}:`), v])
  if (Array.isArray(v)) return Buffer.concat([Buffer.from('l'), ...v.map(benc), Buffer.from('e')])
  const parts: Buffer[] = [Buffer.from('d')]
  for (const k of Object.keys(v).sort()) {
    parts.push(benc(k), benc(v[k]))
  }
  parts.push(Buffer.from('e'))
  return Buffer.concat(parts)
}

function multiFileTorrent(): { bytes: Buffer; infohash: string } {
  const info: Benc = {
    name: 'TestPack',
    'piece length': 16384,
    pieces: Buffer.alloc(40),
    files: [
      { length: 1000, path: ['movie.mp4'] },
      { length: 500, path: ['subs', 'en.srt'] },
      { length: 200, path: ['readme.txt'] }
    ]
  }
  const infoBytes = benc(info)
  const bytes = benc({ announce: 'http://tracker.local/announce', info })
  return { bytes, infohash: createHash('sha1').update(infoBytes).digest('hex') }
}

function singleFileTorrent(): Buffer {
  return benc({
    announce: 'http://tracker.local/announce',
    info: {
      name: 'ubuntu-test.iso',
      length: 12345,
      'piece length': 262144,
      pieces: Buffer.alloc(20)
    }
  })
}

describe('torrent metadata parsing (v1.7)', () => {
  it('parses a multi-file torrent: files, indexes, paths, totals', () => {
    const { bytes, infohash } = multiFileTorrent()
    const meta = parseTorrentMetadata(bytes)
    assert.equal(meta.name, 'TestPack')
    assert.equal(meta.infoHash, infohash)
    assert.equal(meta.pieceLength, 16384)
    assert.equal(meta.totalBytes, 1700)
    assert.deepEqual(meta.trackers, ['http://tracker.local/announce'])
    assert.deepEqual(
      meta.files.map((f) => [f.index, f.path, f.length]),
      [
        [1, 'TestPack/movie.mp4', 1000],
        [2, 'TestPack/subs/en.srt', 500],
        [3, 'TestPack/readme.txt', 200]
      ]
    )
  })

  it('parses a single-file torrent', () => {
    const meta = parseTorrentMetadata(singleFileTorrent())
    assert.equal(meta.name, 'ubuntu-test.iso')
    assert.equal(meta.totalBytes, 12345)
    assert.deepEqual(meta.files, [
      { index: 1, path: 'ubuntu-test.iso', length: 12345, completedLength: 0 }
    ])
  })

  it('rejects garbage and torrents without an info dict', () => {
    assert.throws(() => parseTorrentMetadata(Buffer.from('not a torrent')))
    assert.throws(() => parseTorrentMetadata(benc({ announce: 'http://x' })))
    assert.throws(() => parseTorrentMetadata(benc({ info: { name: 'x' } })))
  })

  it('utf-8 file names survive (name.utf-8 / path.utf-8)', () => {
    const bytes = benc({
      info: {
        name: 'fallback',
        'name.utf-8': 'বাংলা প্যাক',
        'piece length': 16384,
        pieces: Buffer.alloc(20),
        files: [{ length: 10, path: ['a.bin'], 'path.utf-8': ['ক.bin'] }]
      }
    })
    const meta = parseTorrentMetadata(bytes)
    assert.equal(meta.name, 'বাংলা প্যাক')
    assert.equal(meta.files[0].path, 'বাংলা প্যাক/ক.bin')
  })
})

describe('torrent selection logic (v1.7)', () => {
  const files = parseTorrentMetadata(multiFileTorrent().bytes).files

  it('fullSelection selects everything, expanded', () => {
    const sel = fullSelection(files)
    assert.deepEqual(sel.selected, [1, 2, 3])
    assert.equal(sel.expanded, true)
    assert.equal(selectedBytes(files, sel.selected), 1700)
  })

  it('normalizeSelection drops bad indexes and sorts', () => {
    const sel = normalizeSelection(files, [3, 1, 99, 0, 3], { '1': 'high', '9': 'high' })
    assert.deepEqual(sel.selected, [1, 3])
    assert.deepEqual(sel.priorities, { '1': 'high' })
    assert.equal(sel.expanded, false)
  })

  it('normalizeSelection without any high priority is expanded at once', () => {
    const sel = normalizeSelection(files, [2], {})
    assert.equal(sel.expanded, true)
  })

  it('staged options: high files first with head/tail prioritization', () => {
    const sel = normalizeSelection(files, [1, 3], { '1': 'high' })
    assert.deepEqual(torrentSelectOptions(sel), {
      'select-file': '1',
      'bt-prioritize-piece': 'head,tail'
    })
  })

  it('expanded options select every chosen file (head/tail stays for the high file)', () => {
    const sel = { selected: [1, 3], priorities: { '1': 'high' as const }, expanded: true }
    assert.deepEqual(torrentSelectOptions(sel), {
      'select-file': '1,3',
      'bt-prioritize-piece': 'head,tail'
    })
    const plain = { selected: [2], priorities: {}, expanded: true }
    assert.deepEqual(torrentSelectOptions(plain), { 'select-file': '2' })
  })

  it('shouldExpandSelection waits until every high file is complete', () => {
    const sel = normalizeSelection(files, [1, 3], { '1': 'high' })
    const partial = files.map((f) => ({ ...f, completedLength: f.index === 1 ? 999 : 0 }))
    assert.equal(shouldExpandSelection(sel, partial), false)
    const done = files.map((f) => ({ ...f, completedLength: f.index === 1 ? 1000 : 0 }))
    assert.equal(shouldExpandSelection(sel, done), true)
    assert.equal(shouldExpandSelection({ ...sel, expanded: true }, done), false)
  })

  it('videoFileIndexes picks video extensions only', () => {
    assert.deepEqual(videoFileIndexes(files), [1])
  })
})

describe('renderer torrent tree helpers (v1.7)', () => {
  const files = parseTorrentMetadata(multiFileTorrent().bytes).files

  it('builds a folder tree with summed lengths', () => {
    const root = buildTorrentTree(files)
    assert.equal(root.length, 1700)
    assert.equal(root.children.length, 1)
    const pack = root.children[0]
    assert.equal(pack.name, 'TestPack')
    assert.deepEqual(treeIndexes(pack), [1, 2, 3])
    const subs = pack.children.find((c) => c.name === 'subs')
    assert.ok(subs)
    assert.equal(subs.length, 500)
    assert.deepEqual(treeIndexes(subs), [2])
  })

  it('checkbox state: all / some / none', () => {
    const pack = buildTorrentTree(files).children[0]
    assert.equal(nodeCheckState(pack, new Set([1, 2, 3])), 'all')
    assert.equal(nodeCheckState(pack, new Set([1])), 'some')
    assert.equal(nodeCheckState(pack, new Set()), 'none')
  })

  it('toggleIndexes adds and removes whole folders', () => {
    const on = toggleIndexes(new Set([1]), [2, 3], true)
    assert.deepEqual([...on].sort(), [1, 2, 3])
    const off = toggleIndexes(on, [2], false)
    assert.deepEqual([...off].sort(), [1, 3])
  })

  it('selectedBytes + video indexes mirror the main-process math', () => {
    assert.equal(rendererSelectedBytes(files, new Set([1, 3])), 1200)
    assert.deepEqual(rendererVideoIndexes(files), [1])
  })

  it('cyclePriority toggles high on and off', () => {
    const on = cyclePriority({}, 2)
    assert.deepEqual(on, { '2': 'high' })
    assert.deepEqual(cyclePriority(on, 2), {})
  })
})
