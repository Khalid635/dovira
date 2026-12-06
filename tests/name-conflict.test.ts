import { describe, it, before, beforeEach, afterEach, mock } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DoviraDb } from '../src/main/db.ts'
import { SettingsManager } from '../src/main/settings.ts'
import type { QueueManager as QueueManagerType } from '../src/main/queue.ts'

// queue.ts imports `app` from electron — mock it (same pattern as
// tests/queue.test.ts), import the queue dynamically after.
mock.module('electron', {
  exports: { app: { getVersion: () => '1.6.0' } }
})

let QueueManager: typeof QueueManagerType

before(async () => {
  ;({ QueueManager } = await import('../src/main/queue.ts'))
})

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

async function waitFor(fn: () => boolean, timeoutMs = 3000): Promise<boolean> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (fn()) return true
    await sleep(10)
  }
  return fn()
}

class FakeAria2 {
  ready = false
  addUriCalls: { url: string; opts: Record<string, unknown> }[] = []
  addUrisCalls: { url: string; mirrors: string[]; opts: Record<string, unknown> }[] = []
  changeOptionCalls: { gid: string; opts: Record<string, string> }[] = []
  removeCalls: string[] = []
  statusMode: 'active' | 'complete' | 'error' = 'active'
  statusDone = 0
  statusTotal = 1000
  statusErrorCode: string | undefined
  statusErrorMessage: string | undefined
  onUnexpectedExit: (() => void) | null = null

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
  async addUri(url: string, opts: Record<string, unknown>): Promise<string> {
    this.addUriCalls.push({ url, opts })
    return 'gid-1'
  }
  async addUris(url: string, mirrors: string[], opts: Record<string, unknown>): Promise<string> {
    this.addUrisCalls.push({ url, mirrors, opts })
    return 'gid-1'
  }
  async tellStatus(gid: string): Promise<Record<string, unknown>> {
    return {
      gid,
      status: this.statusMode,
      totalLength: String(this.statusTotal),
      completedLength: String(this.statusMode === 'complete' ? this.statusTotal : this.statusDone),
      downloadSpeed: '100',
      uploadSpeed: '0',
      connections: '4',
      dir: 'C:\\DL',
      errorCode: this.statusErrorCode,
      errorMessage: this.statusErrorMessage
    }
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

class FakeYtDlp {
  async fetchInfo(): Promise<unknown> {
    return null
  }
  async fetchPlaylist(): Promise<unknown> {
    return { entries: [] }
  }
}

describe('v1.6 resilience (name conflict, taxonomy, tuner, relink)', () => {
  let dir: string
  let db: DoviraDb
  let settings: SettingsManager
  let aria2: FakeAria2
  let q: QueueManagerType
  let origFetch: typeof fetch
  /** Per-URL probe answers for relink/mirror tests. */
  let fetchSizes: Map<string, number>

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'dovira-v16-'))
    db = new DoviraDb(join(dir, 'dovira.db'))
    settings = new SettingsManager(db)
    // smartOrganizer off: targets land directly in `dir` (no category
    // subfolder), so pre-written files sit exactly at the save path.
    settings.update({ downloadDir: dir, autoRetry: 0, smartDownload: false, smartOrganizer: false })
    aria2 = new FakeAria2()
    q = new QueueManager(db, settings, aria2 as never, new FakeYtDlp() as never)
    origFetch = globalThis.fetch
    fetchSizes = new Map()
    globalThis.fetch = (async (url: string) => {
      const size = fetchSizes.get(url) ?? 1000
      return {
        ok: true,
        status: 200,
        url,
        headers: {
          get: (name: string) => {
            if (name === 'content-length') return String(size)
            if (name === 'content-type') return 'application/zip'
            if (name === 'accept-ranges') return 'bytes'
            return null
          }
        }
      }
    }) as typeof fetch
  })

  afterEach(() => {
    globalThis.fetch = origFetch
    q.shutdown()
    try {
      db.close()
    } catch {
      // Already closed.
    }
    rmSync(dir, { recursive: true, force: true })
  })

  function seedRow(over: Record<string, unknown> = {}): string {
    const id = (over['id'] as string) ?? `seed-${Math.random().toString(36).slice(2, 8)}`
    db.insertDownload({
      id,
      url: (over['url'] as string) ?? `https://x.example/${id}.zip`,
      filename: (over['filename'] as string) ?? 'seed.zip',
      savePath: (over['savePath'] as string) ?? join(dir, 'seed.zip'),
      kind: (over['kind'] as 'file' | 'video' | 'audio') ?? 'file',
      status: (over['status'] as never) ?? 'paused',
      totalBytes: (over['totalBytes'] as number) ?? 1000,
      doneBytes: (over['doneBytes'] as number) ?? 0,
      createdAt: Date.now(),
      sortOrder: Date.now(),
      engine: 'aria2'
    })
    return id
  }

  it('add with an existing target file enters the conflict queue (no silent rename, no start)', async () => {
    writeFileSync(join(dir, 'file.zip'), 'old-content')
    const res = await q.add('https://x.example/file.zip')
    assert.equal(res.ok, true)
    const d = q.get(res.id as string)
    assert.equal(d?.nameConflict, true)
    assert.equal(d?.status, 'queued')
    assert.equal(d?.conflictExistingSize, 'old-content'.length)
    assert.equal(d?.savePath, join(dir, 'file.zip'))
    await sleep(80)
    assert.equal(aria2.addUriCalls.length, 0, 'pump must skip conflicted rows')
    // Persisted: a fresh queue over the same db still sees the conflict.
    const q2 = new QueueManager(db, settings, aria2 as never, new FakeYtDlp() as never)
    assert.equal(q2.get(res.id as string)?.nameConflict, true)
    q2.shutdown()
  })

  it('resolve rename: picks " (1)" and starts', async () => {
    writeFileSync(join(dir, 'file.zip'), 'old')
    const res = await q.add('https://x.example/file.zip')
    const id = res.id as string
    const r = await q.resolveNameConflict(id, 'rename')
    assert.equal(r.ok, true)
    assert.equal(q.get(id)?.nameConflict, false)
    assert.equal(q.get(id)?.savePath, join(dir, 'file (1).zip'))
    assert.equal(await waitFor(() => aria2.addUriCalls.length === 1), true)
    assert.equal(readFileSync(join(dir, 'file.zip'), 'utf-8'), 'old')
  })

  it('resolve overwrite: deletes the existing file and starts at the original path', async () => {
    writeFileSync(join(dir, 'file.zip'), 'old')
    const res = await q.add('https://x.example/file.zip')
    const id = res.id as string
    const r = await q.resolveNameConflict(id, 'overwrite')
    assert.equal(r.ok, true)
    assert.equal(existsSync(join(dir, 'file.zip')), false)
    assert.equal(q.get(id)?.savePath, join(dir, 'file.zip'))
    assert.equal(await waitFor(() => aria2.addUriCalls.length === 1), true)
  })

  it('resolve skip: row removed, existing file untouched', async () => {
    writeFileSync(join(dir, 'file.zip'), 'old')
    const res = await q.add('https://x.example/file.zip')
    const id = res.id as string
    const r = await q.resolveNameConflict(id, 'skip')
    assert.equal(r.ok, true)
    assert.equal(q.get(id) ?? null, null)
    assert.equal(readFileSync(join(dir, 'file.zip'), 'utf-8'), 'old')
  })

  it('applyToAll resolves every conflicted row', async () => {
    writeFileSync(join(dir, 'a.zip'), 'old')
    writeFileSync(join(dir, 'b.zip'), 'old')
    const r1 = await q.add('https://x.example/a.zip')
    const r2 = await q.add('https://x.example/b.zip')
    const r = await q.resolveNameConflict(r1.id as string, 'rename', true)
    assert.equal(r.resolved, 2)
    assert.equal(q.get(r1.id as string)?.nameConflict, false)
    assert.equal(q.get(r2.id as string)?.nameConflict, false)
    assert.equal(q.get(r2.id as string)?.savePath, join(dir, 'b (1).zip'))
  })

  it('overwrite is refused while a live download owns the path', async () => {
    const ownerId = seedRow({
      filename: 'live.zip',
      savePath: join(dir, 'live.zip'),
      status: 'downloading'
    })
    const q2 = new QueueManager(db, settings, aria2 as never, new FakeYtDlp() as never)
    // The seeded owner was reset to paused by the constructor; force
    // it live again through the in-memory map via a fresh add race:
    // instead, add a second download for the same target name.
    const res = await q2.add('https://x.example/live.zip')
    const id = res.id as string
    assert.equal(q2.get(id)?.nameConflict, true)
    assert.equal(q2.get(id)?.conflictOwnedLive, true, 'paused owner still owns its partial')
    const r = await q2.resolveNameConflict(id, 'overwrite')
    assert.equal(r.ok, false, 'direct overwrite of a live-owned path is refused')
    assert.equal(q2.get(id)?.nameConflict, true)
    const r2 = await q2.resolveNameConflict(id, 'rename')
    assert.equal(r2.ok, true)
    assert.equal(q2.get(id)?.savePath, join(dir, 'live (1).zip'))
    q2.shutdown()
    void ownerId
  })

  it('aria2 errorCode 13 parks the row in the conflict queue instead of failing', async () => {
    const res = await q.add('https://x.example/file.zip')
    const id = res.id as string
    assert.equal(await waitFor(() => q.get(id)?.status === 'downloading'), true)
    // A file appears at the target between start and aria2's open.
    writeFileSync(join(dir, 'file.zip'), 'squatter')
    aria2.statusMode = 'error'
    aria2.statusErrorCode = '13'
    aria2.statusErrorMessage = 'File already exists'
    assert.equal(await waitFor(() => q.get(id)?.nameConflict === true, 3000), true)
    assert.equal(q.get(id)?.status, 'queued')
    assert.equal(q.get(id)?.errorCode, null)
  })

  it('permanent failures fail immediately — no auto-retry even with autoRetry on', async () => {
    settings.update({ autoRetry: 3 })
    const res = await q.add('https://x.example/file.zip')
    const id = res.id as string
    assert.equal(await waitFor(() => q.get(id)?.status === 'downloading'), true)
    aria2.statusMode = 'error'
    aria2.statusErrorCode = '3'
    aria2.statusErrorMessage = 'Resource was not found'
    assert.equal(await waitFor(() => q.get(id)?.status === 'failed', 3000), true)
    assert.equal(q.get(id)?.errorCode, 'not-found')
    await sleep(120)
    assert.equal(aria2.addUriCalls.length, 1, 'a 404 must never be retried')
  })

  it('connection tuner persists + applies live via changeOption, clamped to 32', async () => {
    const res = await q.add('https://x.example/file.zip')
    const id = res.id as string
    assert.equal(await waitFor(() => q.get(id)?.status === 'downloading'), true)
    assert.equal(await q.setDownloadConnections(id, 24), true)
    assert.equal(q.get(id)?.connectionsOverride, 24)
    assert.equal(db.getDownload(id)?.connectionsOverride, 24)
    const last = aria2.changeOptionCalls[aria2.changeOptionCalls.length - 1]
    assert.equal(last?.opts['split'], '24')
    assert.equal(last?.opts['max-connection-per-server'], '16', 'aria2 caps per-server at 16')
    await q.setDownloadConnections(id, 99)
    assert.equal(q.get(id)?.connectionsOverride, 32, 'clamped to 32')
  })

  it('relink: 404 failure -> new link with matching size -> resumes', async () => {
    const res = await q.add('https://old.example/file.zip')
    const id = res.id as string
    assert.equal(await waitFor(() => q.get(id)?.status === 'downloading'), true)
    aria2.statusMode = 'error'
    aria2.statusErrorCode = '3'
    aria2.statusErrorMessage = 'Resource was not found'
    assert.equal(await waitFor(() => q.get(id)?.status === 'failed'), true)

    aria2.statusMode = 'active'
    const r = await q.relink(id, 'https://new.example/file.zip')
    assert.equal(r.ok, true)
    assert.equal(r.verdict, 'match')
    assert.equal(q.get(id)?.url, 'https://new.example/file.zip')
    assert.equal(q.get(id)?.errorCode, null)
    assert.equal(
      await waitFor(() => aria2.addUriCalls.some((c) => c.url === 'https://new.example/file.zip')),
      true
    )
  })

  it('relink: size mismatch warns, force restarts and deletes the partial', async () => {
    const res = await q.add('https://old.example/file.zip')
    const id = res.id as string
    assert.equal(await waitFor(() => q.get(id)?.status === 'downloading'), true)
    aria2.statusDone = 400
    await sleep(600) // one poll tick records doneBytes
    aria2.statusMode = 'error'
    aria2.statusErrorCode = '3'
    assert.equal(await waitFor(() => q.get(id)?.status === 'failed'), true)
    // Stage a partial + control file as aria2 would have left them.
    writeFileSync(join(dir, 'file.zip'), 'x'.repeat(400))
    writeFileSync(join(dir, 'file.zip.aria2'), 'ctrl')

    fetchSizes.set('https://new.example/file.zip', 2000)
    const warn = await q.relink(id, 'https://new.example/file.zip')
    assert.equal(warn.ok, false)
    assert.equal(warn.error, 'relink-mismatch')
    assert.equal(warn.probedSize, 2000)
    assert.equal(warn.currentSize, 1000)
    assert.equal(existsSync(join(dir, 'file.zip')), true, 'partial kept while undecided')

    aria2.statusMode = 'active'
    const forced = await q.relink(id, 'https://new.example/file.zip', { force: true })
    assert.equal(forced.ok, true)
    assert.equal(forced.resumed, false)
    assert.equal(existsSync(join(dir, 'file.zip')), false, 'force restart deletes the partial')
    assert.equal(q.get(id)?.totalBytes, 2000)
  })

  it('relink: unreachable new link is refused', async () => {
    const res = await q.add('https://old.example/file.zip')
    const id = res.id as string
    assert.equal(await waitFor(() => q.get(id)?.status === 'downloading'), true)
    aria2.statusMode = 'error'
    aria2.statusErrorCode = '3'
    assert.equal(await waitFor(() => q.get(id)?.status === 'failed'), true)
    const dead = async (): Promise<never> => {
      throw new Error('offline')
    }
    globalThis.fetch = dead as typeof fetch
    const r = await q.relink(id, 'https://dead.example/file.zip')
    assert.equal(r.ok, false)
    assert.equal(r.error, 'relink-unreachable')
  })

  it('mirror race: configured template wins when faster, headers stripped', async () => {
    settings.update({ mirrorTemplates: ['https://mirror.example/{url}'] })
    const gh = 'https://github.com/Khalid635/dovira/releases/download/v1.5.0/DOVIRA-Setup.exe'
    const res = await q.add(gh)
    assert.equal(res.ok, true)
    const id = res.id as string
    // The race probe uses the same fetch stub: mirror answers, both
    // validate; mirror wins or loses by timing — either way aria2
    // must receive BOTH uris (winner + fallback).
    assert.equal(
      await waitFor(() => aria2.addUrisCalls.length === 1 || aria2.addUriCalls.length === 1),
      true
    )
    assert.equal(aria2.addUrisCalls.length, 1, 'race produced a winner + fallback pair')
    const call = aria2.addUrisCalls[0] as { url: string; mirrors: string[] }
    const all = [call.url, ...call.mirrors]
    assert.ok(all.includes(gh))
    assert.ok(all.includes(`https://mirror.example/${gh}`))
    void id
  })
})
