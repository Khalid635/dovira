import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DoviraDb } from '../src/main/db.ts'

describe('data-usage ledger (migration v9)', () => {
  let dir: string
  let db: DoviraDb

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'dovira-usage-'))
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

  it('addUsage accumulates per day, metered and local separately', () => {
    db.addUsage('2026-12-06', 1000, 200)
    db.addUsage('2026-12-06', 500, 0)
    db.addUsage('2026-12-05', 300, 50)
    assert.deepEqual(db.usageForDay('2026-12-06'), { bytes: 1500, localBytes: 200 })
    assert.deepEqual(db.usageForDay('2026-12-05'), { bytes: 300, localBytes: 50 })
    assert.deepEqual(db.usageForDay('2026-12-04'), { bytes: 0, localBytes: 0 })
  })

  it('usageForDays sums a night window across midnight', () => {
    db.addUsage('2026-12-06', 100, 10)
    db.addUsage('2026-12-07', 200, 20)
    db.addUsage('2026-12-08', 999, 999)
    assert.deepEqual(db.usageForDays(['2026-12-06', '2026-12-07']), { bytes: 300, localBytes: 30 })
    assert.deepEqual(db.usageForDays([]), { bytes: 0, localBytes: 0 })
  })

  it('usageForMonth sums only that month', () => {
    db.addUsage('2026-11-30', 1000, 0)
    db.addUsage('2026-12-01', 100, 5)
    db.addUsage('2026-12-31', 200, 7)
    db.addUsage('2027-01-01', 4000, 0)
    assert.deepEqual(db.usageForMonth('2026-12'), { bytes: 300, localBytes: 12 })
    assert.deepEqual(db.usageForMonth('2026-11'), { bytes: 1000, localBytes: 0 })
  })

  it('v1.8 download fields round-trip', () => {
    db.insertDownload({
      id: 'dl-v18',
      url: 'https://github.com/o/r/releases/download/v1/app.exe',
      filename: 'app.exe',
      savePath: join(dir, 'app.exe'),
      kind: 'file',
      nameConflict: false,
      connectionsOverride: 0,
      status: 'completed',
      totalBytes: 1000,
      doneBytes: 1000,
      createdAt: 1000,
      remoteId: null,
      formatId: null,
      completedAt: 2000,
      isLocal: true
    })
    db.updateDownload('dl-v18', {
      publisherSha256: 'a'.repeat(64),
      publisherVerified: true,
      frameHash: '0123456789abcdef',
      duplicateOfId: 'dl-other',
      originalFilename: 'app (1).exe',
      suggestedName: 'App.exe',
      categorySuggested: 'Programs'
    })
    const d = db.getDownload('dl-v18')
    assert.ok(d)
    assert.equal(d.isLocal, true)
    assert.equal(d.publisherSha256, 'a'.repeat(64))
    assert.equal(d.publisherVerified, true)
    assert.equal(d.frameHash, '0123456789abcdef')
    assert.equal(d.duplicateOfId, 'dl-other')
    assert.equal(d.originalFilename, 'app (1).exe')
    assert.equal(d.suggestedName, 'App.exe')
    assert.equal(d.categorySuggested, 'Programs')
    assert.equal(d.budgetPaused, false)
  })

  it('updateDownload patches v1.8 fields', () => {
    db.insertDownload({
      id: 'dl-patch',
      url: 'https://x.example/v.mp4',
      filename: 'v.mp4',
      savePath: join(dir, 'v.mp4'),
      kind: 'video',
      nameConflict: false,
      connectionsOverride: 0,
      status: 'completed',
      totalBytes: 10,
      doneBytes: 10,
      createdAt: 1000,
      remoteId: null,
      formatId: null,
      completedAt: 2000
    })
    db.updateDownload('dl-patch', { publisherVerified: false, frameHash: 'ff'.repeat(8) })
    const d = db.getDownload('dl-patch')
    assert.equal(d?.publisherVerified, false)
    assert.equal(d?.frameHash, 'ffffffffffffffff')
  })

  it('listFrameHashes returns completed hashes for dupe checks', () => {
    const insert = (id: string, status: 'completed' | 'queued', frameHash: string | null): void => {
      db.insertDownload({
        id,
        url: `https://x.example/${id}.mp4`,
        filename: `${id}.mp4`,
        savePath: join(dir, `${id}.mp4`),
        kind: 'video',
        nameConflict: false,
        connectionsOverride: 0,
        status,
        totalBytes: 10,
        doneBytes: 10,
        createdAt: 1000,
        remoteId: null,
        formatId: null,
        completedAt: status === 'completed' ? 2000 : null
      })
      if (frameHash) db.updateDownload(id, { frameHash })
    }
    insert('a', 'completed', 'aaaaaaaaaaaaaaaa')
    insert('b', 'completed', null)
    insert('c', 'queued', 'cccccccccccccccc')
    assert.deepEqual(db.listFrameHashes('none'), [{ id: 'a', frameHash: 'aaaaaaaaaaaaaaaa' }])
    // The row being checked never matches itself.
    assert.deepEqual(db.listFrameHashes('a'), [])
  })
})
