import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const require = createRequire(import.meta.url)
const { compareHashes, verifyPayload, sha256File } = require('../scripts/verify-binary-hashes.cjs')

describe('verify-binary-hashes: compareHashes', () => {
  const h = 'a'.repeat(64)
  const h2 = 'b'.repeat(64)

  it('passes when every manifest engine matches', () => {
    const results = compareHashes({ 'yt-dlp': h }, { 'yt-dlp': h })
    assert.deepEqual(
      results.map((r: { status: string }) => r.status),
      ['ok']
    )
  })

  it('flags a hash mismatch (the 2.0.0 installer bug)', () => {
    const results = compareHashes({ 'yt-dlp': h }, { 'yt-dlp': h2 })
    assert.equal(results[0].status, 'mismatch')
  })

  it('flags a manifest engine missing from the payload', () => {
    const results = compareHashes({ 'yt-dlp': h }, { 'yt-dlp': null })
    assert.equal(results[0].status, 'missing')
  })

  it('reports payload engines without a manifest hash as unlisted, not failures', () => {
    const results = compareHashes({ 'yt-dlp': h }, { 'yt-dlp': h, aria2: h2 })
    const aria2 = results.find((r: { name: string }) => r.name === 'aria2')
    assert.equal(aria2.status, 'unlisted')
  })
})

describe('verify-binary-hashes: verifyPayload', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'dovira-verify-'))
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('ok=true when payload files match the manifest', async () => {
    writeFileSync(join(dir, 'yt-dlp.exe'), 'fake-ytdlp')
    const hash = await sha256File(join(dir, 'yt-dlp.exe'))
    const { ok, failures } = await verifyPayload({
      manifest: { win: { 'yt-dlp': hash } },
      platform: 'win',
      binDir: dir
    })
    assert.equal(ok, true)
    assert.equal(failures.length, 0)
  })

  it('ok=false when a payload file differs from the manifest', async () => {
    writeFileSync(join(dir, 'yt-dlp.exe'), 'tampered')
    const { ok, failures } = await verifyPayload({
      manifest: { win: { 'yt-dlp': 'c'.repeat(64) } },
      platform: 'win',
      binDir: dir
    })
    assert.equal(ok, false)
    assert.equal(failures[0].status, 'mismatch')
  })

  it('ok=false when a manifest engine is absent from the payload', async () => {
    const { ok, failures } = await verifyPayload({
      manifest: { win: { 'yt-dlp': 'c'.repeat(64) } },
      platform: 'win',
      binDir: dir
    })
    assert.equal(ok, false)
    assert.equal(failures[0].status, 'missing')
  })
})
