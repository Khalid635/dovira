import { describe, it, before, beforeEach, afterEach, mock } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DoviraDb } from '../src/main/db.ts'
import { SettingsManager } from '../src/main/settings.ts'
import type { QueueManager as QueueManagerType } from '../src/main/queue.ts'

// queue.ts imports `app` from electron — mock it at module scope.
mock.module('electron', {
  exports: { app: { getVersion: () => '1.7.0' } }
})

let QueueManager: typeof QueueManagerType

before(async () => {
  ;({ QueueManager } = await import('../src/main/queue.ts'))
})

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

async function waitFor(fn: () => boolean, timeoutMs = 5000): Promise<boolean> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (fn()) return true
    await sleep(15)
  }
  return fn()
}

// --- torrent fixture ---------------------------------------------------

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
  for (const k of Object.keys(v).sort()) parts.push(benc(k), benc(v[k]))
  parts.push(Buffer.from('e'))
  return Buffer.concat(parts)
}

function torrentBytes(): Buffer {
  return benc({
    announce: 'http://tracker.local/announce',
    info: {
      name: 'TestPack',
      'piece length': 16384,
      pieces: Buffer.alloc(40),
      files: [
        { length: 1000, path: ['movie.mp4'] },
        { length: 500, path: ['subs', 'en.srt'] },
        { length: 200, path: ['readme.txt'] }
      ]
    }
  })
}

// --- fake aria2 ----------------------------------------------------------

interface FakePeer {
  seeder: string
  downloadSpeed: string
  uploadSpeed: string
}

class FakeAria2 {
  ready = false
  addTorrentCalls: { base64: string; opts: Record<string, unknown> }[] = []
  changeOptionCalls: { gid: string; opts: Record<string, string> }[] = []
  removeCalls: string[] = []
  onUnexpectedExit: (() => void) | null = null
  // Scriptable status:
  statusDone = 0
  statusTotal = 1700
  fileCompleted: number[] = [0, 0, 0]
  uploadLength = 0
  peers: FakePeer[] = []

  isReady(): boolean {
    return this.ready
  }
  async start(): Promise<void> {
    this.ready = true
  }
  async stop(): Promise<void> {
    this.ready = false
  }
  getLastLog(): string {
    return ''
  }
  async addUri(): Promise<string> {
    return 'gid-1'
  }
  async addUris(): Promise<string> {
    return 'gid-1'
  }
  async addTorrent(base64: string, opts: Record<string, unknown>): Promise<string> {
    this.addTorrentCalls.push({ base64, opts })
    return 'gid-1'
  }
  statusMode: 'active' | 'complete' = 'active'
  dlDir = 'C:\\DL'

  async tellStatus(gid: string): Promise<Record<string, unknown>> {
    const paths = ['TestPack/movie.mp4', 'TestPack/subs/en.srt', 'TestPack/readme.txt']
    return {
      gid,
      status: this.statusMode,
      totalLength: String(this.statusTotal),
      completedLength: String(this.statusDone),
      downloadSpeed: '100',
      uploadSpeed: '25',
      uploadLength: String(this.uploadLength),
      connections: '3',
      numSeeders: '1',
      numPieces: '1',
      pieceLength: '16384',
      bitfield: '0',
      dir: 'C:\\DL',
      files: paths.map((p, i) => ({
        path: `${this.dlDir}\\${p.replaceAll('/', '\\')}`,
        length: String([1000, 500, 200][i]),
        completedLength: String(this.fileCompleted[i]),
        uris: []
      }))
    }
  }
  async getPeers(): Promise<FakePeer[]> {
    return this.peers
  }
  async getGlobalOption(): Promise<Record<string, string>> {
    return { 'enable-dht': 'true' }
  }
  async pause(gid: string): Promise<string> {
    return gid
  }
  async unpause(gid: string): Promise<string> {
    return gid
  }
  async remove(gid: string): Promise<string> {
    this.removeCalls.push(gid)
    return gid
  }
  async removeDownloadResult(gid: string): Promise<string> {
    return gid
  }
  async changeOption(gid: string, opts: Record<string, string>): Promise<string> {
    this.changeOptionCalls.push({ gid, opts })
    return 'OK'
  }
  async changeGlobalOption(): Promise<string> {
    return 'OK'
  }
}

describe('QueueManager torrent selection (v1.7)', () => {
  let dir: string
  let db: DoviraDb
  let settings: SettingsManager
  let aria2: FakeAria2
  let q: QueueManagerType

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'dovira-queue-torrent-'))
    db = new DoviraDb(join(dir, 'dovira.db'))
    settings = new SettingsManager(db)
    settings.update({ downloadDir: dir, autoRetry: 0, smartDownload: false })
    aria2 = new FakeAria2()
    aria2.dlDir = dir
    q = new QueueManager(db, settings, aria2 as never, null)
  })

  afterEach(() => {
    q.shutdown()
    try {
      db.close()
    } catch {
      // Already closed.
    }
    rmSync(dir, { recursive: true, force: true })
  })

  function writeTorrent(): string {
    const p = join(dir, 'testpack.torrent')
    writeFileSync(p, torrentBytes())
    return p
  }

  it('adding a .torrent fetches metadata and parks for selection (no start)', async () => {
    const res = await q.addTorrentFile(writeTorrent())
    assert.equal(res.ok, true)
    const id = res.id as string
    assert.equal(await waitFor(() => q.list().find((d) => d.id === id)?.torrentSelectionPending === true), true)
    const d = q.list().find((x) => x.id === id)
    assert.ok(d)
    assert.equal(d.status, 'queued')
    assert.equal(d.torrentFiles.length, 3)
    assert.equal(d.totalBytes, 1700)
    assert.deepEqual(d.torrentSelected, [1, 2, 3])
    // The pump must not have started it.
    await sleep(150)
    assert.equal(aria2.addTorrentCalls.length, 0)
    // Persisted for a restart.
    const row = db.getDownload(id)
    assert.equal(row?.torrentSelectionPending, true)
    assert.equal(row?.torrentFiles.length, 3)
  })

  it('confirm starts with staged select-file; expansion widens after high completes', async () => {
    const res = await q.addTorrentFile(writeTorrent())
    const id = res.id as string
    await waitFor(() => q.list().find((d) => d.id === id)?.torrentSelectionPending === true)
    const conf = await q.confirmTorrentSelection(id, [1, 3], { '1': 'high' })
    assert.equal(conf.ok, true)
    assert.equal(await waitFor(() => aria2.addTorrentCalls.length === 1), true)
    const opts = aria2.addTorrentCalls[0].opts
    assert.equal(opts['select-file'], '1')
    assert.equal(opts['bt-prioritize-piece'], 'head,tail')
    const d0 = q.list().find((x) => x.id === id)
    assert.equal(d0?.totalBytes, 1200)
    // High file completes -> selection widens to 1,3 via changeOption.
    aria2.fileCompleted = [1000, 0, 0]
    aria2.statusDone = 1000
    assert.equal(
      await waitFor(() =>
        aria2.changeOptionCalls.some((c) => c.opts['select-file'] === '1,3')
      ),
      true
    )
    const d1 = q.list().find((x) => x.id === id)
    assert.equal(d1?.torrentSelectionExpanded, true)
    assert.equal(db.getDownload(id)?.torrentSelectionExpanded, true)
  })

  it('swarm detail: peers, seeders/leechers, upload, ratio, DHT from the poller', async () => {
    aria2.peers = [
      { seeder: 'true', downloadSpeed: '5000', uploadSpeed: '100' },
      { seeder: 'false', downloadSpeed: '2000', uploadSpeed: '50' },
      { seeder: 'false', downloadSpeed: '0', uploadSpeed: '0' }
    ]
    aria2.uploadLength = 300
    aria2.statusDone = 600
    const res = await q.addTorrentFile(writeTorrent())
    const id = res.id as string
    await waitFor(() => q.list().find((d) => d.id === id)?.torrentSelectionPending === true)
    await q.confirmTorrentSelection(id, [1, 2, 3], {})
    assert.equal(
      await waitFor(() => (q.list().find((d) => d.id === id)?.peers ?? 0) === 3),
      true
    )
    const d = q.list().find((x) => x.id === id)
    assert.ok(d)
    assert.equal(d.seeders, 1)
    assert.equal(d.leechers, 2)
    assert.equal(d.uploadBytes, 300)
    assert.equal(d.uploadSpeedBps, 25)
    assert.equal(d.ratio, 0.5)
    assert.equal(d.topPeerDownBps, 5000)
    assert.equal(d.topPeerUpBps, 100)
    assert.equal(d.dhtEnabled, true)
    assert.equal(d.torrentFiles[0].completedLength, 0)
  })

  it('cancel removes the parked row; empty selection is refused', async () => {
    const res = await q.addTorrentFile(writeTorrent())
    const id = res.id as string
    await waitFor(() => q.list().find((d) => d.id === id)?.torrentSelectionPending === true)
    const empty = await q.confirmTorrentSelection(id, [], {})
    assert.equal(empty.ok, false)
    assert.equal(await q.cancelTorrentSelection(id), true)
    assert.equal(q.list().find((d) => d.id === id), undefined)
    assert.equal(db.getDownload(id), null)
  })

  it('torrentStartImmediately skips the dialog and starts at once', async () => {
    settings.update({ torrentStartImmediately: true })
    const res = await q.addTorrentFile(writeTorrent())
    const id = res.id as string
    assert.equal(await waitFor(() => aria2.addTorrentCalls.length === 1), true)
    const d = q.list().find((x) => x.id === id)
    assert.equal(d?.torrentSelectionPending, false)
    assert.deepEqual(d?.torrentSelected, [1, 2, 3])
    assert.equal(aria2.addTorrentCalls[0].opts['select-file'], '1,2,3')
  })

  it('completion removes deselected files aria2 materialized (shared pieces)', async () => {
    const res = await q.addTorrentFile(writeTorrent())
    const id = res.id as string
    await waitFor(() => q.list().find((d) => d.id === id)?.torrentSelectionPending === true)
    await q.confirmTorrentSelection(id, [1, 2], {})
    await waitFor(() => aria2.addTorrentCalls.length === 1)
    // Simulate aria2 having written the deselected readme (shared piece).
    const { mkdirSync, existsSync } = await import('node:fs')
    mkdirSync(join(dir, 'TestPack', 'subs'), { recursive: true })
    writeFileSync(join(dir, 'TestPack', 'movie.mp4'), Buffer.alloc(1000))
    writeFileSync(join(dir, 'TestPack', 'subs', 'en.srt'), Buffer.alloc(500))
    writeFileSync(join(dir, 'TestPack', 'readme.txt'), Buffer.alloc(200))
    // Fake completion: status complete on next poll.
    aria2.statusMode = 'complete'
    assert.equal(
      await waitFor(() => q.list().find((d) => d.id === id)?.status === 'completed'),
      true
    )
    assert.equal(existsSync(join(dir, 'TestPack', 'readme.txt')), false)
    assert.equal(existsSync(join(dir, 'TestPack', 'movie.mp4')), true)
    assert.equal(existsSync(join(dir, 'TestPack', 'subs', 'en.srt')), true)
  })

  it('a corrupt .torrent fails honestly with torrent-metadata', async () => {
    const p = join(dir, 'broken.torrent')
    writeFileSync(p, Buffer.from('this is not bencode'))
    const res = await q.addTorrentFile(p)
    const id = res.id as string
    assert.equal(
      await waitFor(() => q.list().find((d) => d.id === id)?.status === 'failed'),
      true
    )
    assert.equal(q.list().find((d) => d.id === id)?.errorCode, 'torrent-metadata')
  })
})
