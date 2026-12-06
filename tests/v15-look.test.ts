import { describe, it, before, beforeEach, afterEach, mock } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  bitfieldSegments,
  countDownloadedPieces,
  percentOf,
  percentSegments,
  pieceDone
} from '../src/renderer/src/util/pieces.ts'
import {
  batchCounts,
  EMPTY_SELECTION,
  pruneSelection,
  selectAll,
  toggleSelect
} from '../src/renderer/src/util/selection.ts'
import {
  categoryCounts,
  categoryOf,
  filterByCategory,
  folderForCategory,
  guessCategory
} from '../src/renderer/src/util/categories.ts'
import { virtualWindow } from '../src/renderer/src/util/virtual.ts'
import {
  applyListFilter,
  sortDownloads,
  visibleDownloads
} from '../src/renderer/src/util/listView.ts'
import { DoviraDb } from '../src/main/db.ts'
import type { QueueManager as QueueManagerType } from '../src/main/queue.ts'
import { sha256File } from '../src/main/checksum.ts'

// queue.ts imports `app` from electron - mock it, then import the queue
// dynamically (same pattern as tests/queue.test.ts).
mock.module('electron', {
  exports: { app: { getVersion: () => '1.5.0' } }
})

let QueueManager: typeof QueueManagerType

before(async () => {
  ;({ QueueManager } = await import('../src/main/queue.ts'))
})
import { SettingsManager, DEFAULT_SETTINGS } from '../src/main/settings.ts'
import type { DownloadInfo, Settings } from '../src/main/types.ts'

function row(over: Partial<DownloadInfo>): DownloadInfo {
  return {
    id: over.id ?? 'x',
    url: 'https://example.com/f.bin',
    title: null,
    filename: over.filename ?? 'f.bin',
    savePath: '/tmp/f.bin',
    kind: over.kind ?? 'file',
    formatLabel: null,
    status: over.status ?? 'queued',
    totalBytes: over.totalBytes ?? 1000,
    doneBytes: over.doneBytes ?? 0,
    speedBps: 0,
    etaSeconds: null,
    errorCode: null,
    errorMessage: null,
    thumbnailUrl: null,
    site: null,
    createdAt: over.createdAt ?? 1000,
    startedAt: null,
    completedAt: null,
    engine: 'aria2',
    formatString: null,
    formatId: null,
    ytdlpState: null,
    sortOrder: over.sortOrder ?? 1000,
    speedLimitKBps: 0,
    pinned: over.pinned ?? false,
    category: over.category ?? 'Others',
    sha256: null,
    sha256CheckedAt: null,
    pieceBitfield: null,
    numPieces: 0,
    pieceLength: 0,
    connections: 0,
    seeders: 0,
    retryCount: 0
  }
}

describe('v1.5 pieces (bitfield -> chunk-map segments)', () => {
  it('pieceDone is MSB-first within each nibble', () => {
    // 0x8 = 1000 -> only piece 0; 0x1 = 0001 -> only piece 3.
    assert.equal(pieceDone('8', 0), true)
    assert.equal(pieceDone('8', 1), false)
    assert.equal(pieceDone('1', 3), true)
    assert.equal(pieceDone('f0', 3), true)
    assert.equal(pieceDone('f0', 4), false)
    assert.equal(pieceDone('', 0), false)
  })

  it('countDownloadedPieces masks bits beyond numPieces', () => {
    assert.equal(countDownloadedPieces('ff', 8), 8)
    assert.equal(countDownloadedPieces('ff', 5), 5)
    assert.equal(countDownloadedPieces('a0', 8), 2)
    assert.equal(countDownloadedPieces(null, 8), 0)
    assert.equal(countDownloadedPieces('ff', 0), 0)
  })

  it('bitfieldSegments buckets into full/partial/empty', () => {
    assert.deepEqual(bitfieldSegments('f0', 8, 4), ['full', 'full', 'empty', 'empty'])
    // 8 pieces into 2 buckets: first bucket 1110 -> partial, second 0001 -> partial
    assert.deepEqual(bitfieldSegments('e1', 8, 2), ['partial', 'partial'])
    assert.deepEqual(bitfieldSegments('ff', 8, 72), Array(8).fill('full'))
    assert.deepEqual(bitfieldSegments(null, 8), [])
    assert.deepEqual(bitfieldSegments('ff', 0), [])
  })

  it('percentSegments fills left-to-right and clamps', () => {
    assert.deepEqual(percentSegments(50, 4), ['full', 'full', 'empty', 'empty'])
    assert.deepEqual(percentSegments(150, 3), ['full', 'full', 'full'])
    assert.deepEqual(percentSegments(-5, 2), ['empty', 'empty'])
    assert.deepEqual(percentSegments(null), [])
  })

  it('percentOf handles unknown totals', () => {
    assert.equal(percentOf(50, 200), 25)
    assert.equal(percentOf(10, 0), null)
    assert.equal(percentOf(300, 200), 100)
  })
})

describe('v1.5 selection state', () => {
  const ids = ['a', 'b', 'c', 'd']

  it('plain toggle selects, re-anchors, and toggles off', () => {
    const s1 = toggleSelect(EMPTY_SELECTION, 'b', ids, false)
    assert.deepEqual(s1.selected, ['b'])
    assert.equal(s1.anchor, 'b')
    const s2 = toggleSelect(s1, 'b', ids, false)
    assert.deepEqual(s2.selected, [])
  })

  it('shift-click selects the range from the anchor', () => {
    const s1 = toggleSelect(EMPTY_SELECTION, 'b', ids, false)
    const s2 = toggleSelect(s1, 'd', ids, true)
    assert.deepEqual([...s2.selected].sort(), ['b', 'c', 'd'])
    assert.equal(s2.anchor, 'b')
    const s3 = toggleSelect(s2, 'a', ids, true)
    assert.deepEqual([...s3.selected].sort(), ['a', 'b', 'c', 'd'])
  })

  it('selectAll merges and prune drops dead ids', () => {
    const s1 = selectAll(EMPTY_SELECTION, ['a', 'b'])
    const s2 = selectAll(s1, ['b', 'c'])
    assert.deepEqual([...s2.selected].sort(), ['a', 'b', 'c'])
    const s3 = pruneSelection({ selected: ['a', 'z'], anchor: 'z' }, ids)
    assert.deepEqual(s3.selected, ['a'])
    assert.equal(s3.anchor, null)
  })

  it('batchCounts gates actions by status', () => {
    const downloads = [
      { id: 'a', status: 'downloading' },
      { id: 'b', status: 'paused' },
      { id: 'c', status: 'failed' },
      { id: 'd', status: 'completed' }
    ]
    assert.deepEqual(batchCounts(downloads, ['a', 'b', 'c', 'd']), {
      total: 4,
      pausable: 1,
      resumable: 1,
      retryable: 1,
      removable: 4
    })
    assert.deepEqual(batchCounts(downloads, []), {
      total: 0,
      pausable: 0,
      resumable: 0,
      retryable: 0,
      removable: 0
    })
  })
})

describe('v1.5 categories', () => {
  it('categoryOf prefers the persisted category, else guesses', () => {
    assert.equal(categoryOf({ category: 'Music', filename: 'x.mp4', kind: 'video' }), 'Music')
    assert.equal(
      categoryOf({ category: 'Bogus' as never, filename: 'song.mp3', kind: 'file' }),
      'Music'
    )
    assert.equal(categoryOf({ category: 'Others', filename: 'report.pdf', kind: 'file' }), 'Others')
    assert.equal(guessCategory('movie.mkv', 'file'), 'Video')
    assert.equal(guessCategory('clip', 'audio'), 'Music')
    assert.equal(guessCategory('archive.zip', 'file'), 'Archives')
  })

  it('filter + counts agree', () => {
    const rows = [
      row({ id: '1', category: 'Video', filename: 'a.mp4' }),
      row({ id: '2', category: 'Music', filename: 'b.mp3' }),
      row({ id: '3', category: 'Video', filename: 'c.mkv' })
    ]
    assert.equal(filterByCategory(rows, 'Video').length, 2)
    assert.equal(filterByCategory(rows, 'all').length, 3)
    const counts = categoryCounts(rows)
    assert.equal(counts.Video, 2)
    assert.equal(counts.Music, 1)
    assert.equal(counts.Others, 0)
  })

  it('folderForCategory joins with the right separator', () => {
    const win = {
      downloadDir: 'D:\\DL',
      organizerFolders: { Video: 'Video' }
    } as unknown as Settings
    assert.equal(folderForCategory(win, 'Video'), 'D:\\DL\\Video')
    const posix = { downloadDir: '/home/x/dl/', organizerFolders: {} } as unknown as Settings
    assert.equal(folderForCategory(posix, 'Images'), '/home/x/dl/Images')
  })
})

describe('v1.5 virtual window', () => {
  it('windows the middle of a 500-row list', () => {
    const w = virtualWindow(88 * 100, 600, 88, 500, 6)
    assert.equal(w.totalHeight, 88 * 500)
    assert.equal(w.start, 94)
    assert.equal(w.offsetTop, 94 * 88)
    assert.ok(w.end > 100 && w.end < 130)
    assert.ok(w.end - w.start < 40)
  })

  it('clamps at the ends and handles empty lists', () => {
    assert.deepEqual(virtualWindow(0, 600, 88, 0), {
      start: 0,
      end: 0,
      offsetTop: 0,
      totalHeight: 0
    })
    const tail = virtualWindow(88 * 499, 600, 88, 500, 6)
    assert.equal(tail.end, 500)
    const head = virtualWindow(0, 600, 88, 500, 6)
    assert.equal(head.start, 0)
  })
})

describe('v1.5 list pipeline', () => {
  it('downloading segment is the in-progress family', () => {
    const rows = [
      row({ id: '1', status: 'downloading' }),
      row({ id: '2', status: 'paused' }),
      row({ id: '3', status: 'queued' }),
      row({ id: '4', status: 'completed' }),
      row({ id: '5', status: 'failed' })
    ]
    assert.deepEqual(
      applyListFilter(rows, 'downloading').map((d) => d.id),
      ['1', '2', '3']
    )
    assert.deepEqual(
      applyListFilter(rows, 'completed').map((d) => d.id),
      ['4']
    )
  })

  it('sort keeps pinned first in every mode', () => {
    const rows = [
      row({ id: 'a', filename: 'b.txt', sortOrder: 2, createdAt: 2, totalBytes: 10 }),
      row({ id: 'b', filename: 'a.txt', sortOrder: 1, createdAt: 1, totalBytes: 99 }),
      row({ id: 'c', filename: 'c.txt', sortOrder: 3, createdAt: 3, pinned: true })
    ]
    assert.deepEqual(
      sortDownloads(rows, 'queue').map((d) => d.id),
      ['c', 'b', 'a']
    )
    assert.deepEqual(
      sortDownloads(rows, 'newest').map((d) => d.id),
      ['c', 'a', 'b']
    )
    assert.deepEqual(
      sortDownloads(rows, 'name').map((d) => d.id),
      ['c', 'b', 'a']
    )
    assert.deepEqual(
      sortDownloads(rows, 'size').map((d) => d.id),
      ['c', 'b', 'a']
    )
  })

  it('visibleDownloads composes filter + category + sort', () => {
    const rows = [
      row({ id: '1', status: 'completed', category: 'Video', filename: 'a.mp4' }),
      row({ id: '2', status: 'completed', category: 'Music', filename: 'b.mp3' }),
      row({ id: '3', status: 'downloading', category: 'Video', filename: 'c.mkv' })
    ]
    assert.deepEqual(
      visibleDownloads(rows, 'completed', 'Video', 'queue').map((d) => d.id),
      ['1']
    )
  })
})

describe('v1.5 db category + sha256 (migration v6)', () => {
  let dir: string
  let db: DoviraDb

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'dovira-v15-'))
    db = new DoviraDb(join(dir, 'dovira.db'))
  })

  afterEach(() => {
    try {
      db.close()
    } catch {
      // Already closed.
    }
    rmSync(dir, { recursive: true, force: true })
  })

  it('category + sha256 round-trip; NULL category derives from filename', () => {
    db.insertDownload({
      id: 'dl-cat',
      url: 'https://x.example/song.mp3',
      filename: 'song.mp3',
      savePath: join(dir, 'song.mp3'),
      kind: 'file',
      status: 'completed',
      totalBytes: 10,
      doneBytes: 10,
      createdAt: 1000,
      category: 'Music'
    })
    db.insertDownload({
      id: 'dl-derive',
      url: 'https://x.example/report.pdf',
      filename: 'report.pdf',
      savePath: join(dir, 'report.pdf'),
      kind: 'file',
      status: 'queued',
      totalBytes: 10,
      doneBytes: 0,
      createdAt: 1001
    })
    const rows = db.listDownloads()
    assert.equal(rows.find((r) => r.id === 'dl-cat')?.category, 'Music')
    assert.equal(rows.find((r) => r.id === 'dl-derive')?.category, 'Documents')

    db.updateDownload('dl-cat', { sha256: 'a'.repeat(64), sha256CheckedAt: 12345 })
    const after = db.listDownloads().find((r) => r.id === 'dl-cat')
    assert.equal(after?.sha256, 'a'.repeat(64))
    assert.equal(after?.sha256CheckedAt, 12345)

    db.updateDownload('dl-cat', { category: 'Others', savePath: join(dir, 'moved.mp3') })
    const moved = db.listDownloads().find((r) => r.id === 'dl-cat')
    assert.equal(moved?.category, 'Others')
    assert.equal(moved?.savePath, join(dir, 'moved.mp3'))
  })

  it('accent defaults to brand green and persists; bogus values normalize', () => {
    assert.equal(DEFAULT_SETTINGS.accent, 'green')
    const m = new SettingsManager(db)
    assert.equal(m.get().accent, 'green')
    m.update({ accent: 'violet' })
    assert.equal(new SettingsManager(db).get().accent, 'violet')
    m.update({ accent: 'bogus' as never })
    assert.equal(m.get().accent, 'green')
  })
})

describe('v1.5 queue moveToCategory + verifyChecksum', () => {
  let dir: string
  let db: DoviraDb
  let settings: SettingsManager

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'dovira-v15q-'))
    db = new DoviraDb(join(dir, 'dovira.db'))
    settings = new SettingsManager(db)
    settings.update({ downloadDir: dir, autoRetry: 0, smartDownload: false })
  })

  afterEach(() => {
    try {
      db.close()
    } catch {
      // Already closed.
    }
    rmSync(dir, { recursive: true, force: true })
  })

  function seedCompleted(id: string, filename: string, category: string): string {
    const savePath = join(dir, filename)
    writeFileSync(savePath, `payload-${id}`)
    db.insertDownload({
      id,
      url: `https://x.example/${filename}`,
      filename,
      savePath,
      kind: 'file',
      status: 'completed',
      totalBytes: 10,
      doneBytes: 10,
      createdAt: 1000,
      completedAt: 2000,
      category: category as never
    })
    return savePath
  }

  it('moveToCategory moves the file and persists category + path', async () => {
    seedCompleted('mv1', 'photo.png', 'Images')
    const q = new QueueManager(db, settings, null, null)
    try {
      const res = await q.moveToCategory(['mv1'], 'Documents', true)
      assert.deepEqual(res, { updated: 1, fileMoved: 1, failed: 0 })
      assert.equal(existsSync(join(dir, 'photo.png')), false)
      assert.equal(existsSync(join(dir, 'Documents', 'photo.png')), true)
      const row = db.listDownloads().find((r) => r.id === 'mv1')
      assert.equal(row?.category, 'Documents')
      assert.equal(row?.savePath, join(dir, 'Documents', 'photo.png'))
    } finally {
      q.shutdown()
    }
  })

  it('moveToCategory without moveFile only retags; bad category fails cleanly', async () => {
    seedCompleted('mv2', 'song.mp3', 'Music')
    const q = new QueueManager(db, settings, null, null)
    try {
      const res = await q.moveToCategory(['mv2'], 'Others', false)
      assert.deepEqual(res, { updated: 1, fileMoved: 0, failed: 0 })
      assert.equal(existsSync(join(dir, 'song.mp3')), true)
      assert.equal(db.listDownloads().find((r) => r.id === 'mv2')?.category, 'Others')
      assert.deepEqual(await q.moveToCategory(['mv2'], 'Nope', true), {
        updated: 0,
        fileMoved: 0,
        failed: 1
      })
    } finally {
      q.shutdown()
    }
  })

  it('verifyChecksum computes, matches, mismatches, and reports missing files', async () => {
    const savePath = seedCompleted('ck1', 'data.bin', 'Others')
    const q = new QueueManager(db, settings, null, null)
    try {
      const expected = await sha256File(savePath)
      const hit = await q.verifyChecksum('ck1', expected)
      assert.equal(hit.ok, true)
      assert.equal(hit.matches, true)
      assert.equal(hit.sha256, expected.toLowerCase())
      assert.equal(db.listDownloads().find((r) => r.id === 'ck1')?.sha256, hit.sha256)

      const miss = await q.verifyChecksum('ck1', '0'.repeat(64))
      assert.equal(miss.ok, true)
      assert.equal(miss.matches, false)

      rmSync(savePath)
      const gone = await q.verifyChecksum('ck1')
      assert.equal(gone.ok, false)
      assert.equal(gone.error, 'file-missing')

      assert.equal((await q.verifyChecksum('no-such-id')).error, 'not-found')
    } finally {
      q.shutdown()
    }
  })
})
