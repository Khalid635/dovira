import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import {
  deriveSharedSecret,
  generatePairKeyPair,
  isValidShareToken,
  newShareToken,
  sasCode,
  sha256Hex,
  shareTokenHash,
  signRequest,
  verifyRequest
} from '../src/main/lan/pairing.ts'
import {
  isPrivateIp,
  isValidContentId,
  magnetInfoHash,
  parseHostPort,
  parseRange,
  safeJoin
} from '../src/main/lan/netUtil.ts'
import { LanIndex } from '../src/main/lan/indexStore.ts'
import { handleLanRequest, LanServer, type LanServerDeps } from '../src/main/lan/lanServer.ts'
import { lanFetchFile, lanHello, lanQueryHashes } from '../src/main/lan/lanClient.ts'

const HASH_A = 'a'.repeat(64)
const HASH_B = 'b'.repeat(64)
const INFOHASH = 'c'.repeat(40)

describe('pairing crypto', () => {
  it('both sides derive the same secret and SAS', () => {
    const a = generatePairKeyPair()
    const b = generatePairKeyPair()
    const sa = deriveSharedSecret(a.privateKey, b.publicKeyB64)
    const sb = deriveSharedSecret(b.privateKey, a.publicKeyB64)
    assert.ok(sa && sb)
    assert.deepEqual(sa, sb)
    assert.equal(sasCode(sa), sasCode(sb))
    assert.match(sasCode(sa), /^\d{6}$/)
  })

  it('rejects malformed peer keys', () => {
    const a = generatePairKeyPair()
    assert.equal(deriveSharedSecret(a.privateKey, 'not-a-key'), null)
    assert.equal(deriveSharedSecret(a.privateKey, ''), null)
  })

  it('sign/verify round-trips and enforces the freshness window', () => {
    const secret = randomBytes(32)
    const now = 1_700_000_000_000
    const sig = signRequest(secret, 'POST', '/lan/v1/index/query', '{"hashes":[]}', now)
    assert.equal(
      verifyRequest(secret, 'POST', '/lan/v1/index/query', '{"hashes":[]}', now, sig, now),
      true
    )
    // Tampered body fails.
    assert.equal(
      verifyRequest(secret, 'POST', '/lan/v1/index/query', '{"hashes":[1]}', now, sig, now),
      false
    )
    // Stale timestamp fails.
    assert.equal(
      verifyRequest(
        secret,
        'POST',
        '/lan/v1/index/query',
        '{"hashes":[]}',
        now,
        sig,
        now + 301_000
      ),
      false
    )
    // Wrong secret fails.
    assert.equal(
      verifyRequest(randomBytes(32), 'POST', '/lan/v1/index/query', '{"hashes":[]}', now, sig, now),
      false
    )
  })

  it('share tokens are 64-hex and hash-stored', () => {
    const t = newShareToken()
    assert.equal(isValidShareToken(t), true)
    assert.equal(shareTokenHash(t), sha256Hex(t))
    assert.equal(isValidShareToken('xyz'), false)
  })
})

describe('netUtil', () => {
  it('private IP filter accepts LAN ranges, rejects public', () => {
    for (const ip of [
      '192.168.0.5',
      '10.0.0.2',
      '172.16.1.1',
      '127.0.0.1',
      '100.121.14.19',
      '::ffff:192.168.1.2'
    ]) {
      assert.equal(isPrivateIp(ip), true, ip)
    }
    for (const ip of ['8.8.8.8', '1.2.3.4', '203.0.113.9', '']) {
      assert.equal(isPrivateIp(ip), false, ip)
    }
  })

  it('range parsing handles open, bounded, suffix and invalid', () => {
    assert.deepEqual(parseRange('bytes=10-', 100), { start: 10, end: 99 })
    assert.deepEqual(parseRange('bytes=10-19', 100), { start: 10, end: 19 })
    assert.deepEqual(parseRange('bytes=-5', 100), { start: 95, end: 99 })
    assert.equal(parseRange(undefined, 100), null)
    assert.equal(parseRange('bytes=100-', 100), 'invalid')
    assert.equal(parseRange('bytes=50-40', 100), 'invalid')
    assert.equal(parseRange('garbage', 100), 'invalid')
  })

  it('safeJoin blocks traversal', () => {
    assert.ok(safeJoin('/tmp/base', 'a/b.txt'))
    assert.equal(safeJoin('/tmp/base', '../escape.txt'), null)
    assert.equal(safeJoin('/tmp/base', 'a/../../escape.txt'), null)
    assert.equal(safeJoin('/tmp/base', '/etc/passwd'), null)
  })

  it('content ids and host:port parse strictly', () => {
    assert.equal(isValidContentId(HASH_A), true)
    assert.equal(isValidContentId('../etc/passwd'), false)
    assert.deepEqual(parseHostPort('192.168.0.10:17542'), { host: '192.168.0.10', port: 17542 })
    assert.equal(parseHostPort('nope'), null)
    assert.equal(parseHostPort('host:99999'), null)
  })

  it('magnet infohash extraction', () => {
    assert.equal(magnetInfoHash(`magnet:?xt=urn:btih:${INFOHASH.toUpperCase()}&dn=x`), INFOHASH)
    assert.equal(magnetInfoHash('https://example.com/f'), null)
  })
})

describe('LanIndex', () => {
  const idx = new LanIndex()
  idx.add({
    sha256: HASH_A,
    size: 100,
    name: 'movie.mkv',
    kind: 'video',
    absPath: '/x/movie.mkv',
    downloadId: 'd1',
    infohash: null,
    torrentPath: null
  })
  idx.add({
    sha256: HASH_B,
    size: 50,
    name: 'ep1.mkv',
    kind: 'video',
    absPath: '/x/show/ep1.mkv',
    downloadId: 'd2',
    infohash: INFOHASH,
    torrentPath: 'show/ep1.mkv'
  })

  it('hash queries answer size only — never names', () => {
    const found = idx.queryHashes([HASH_A, 'd'.repeat(64)])
    assert.deepEqual(found, [{ sha256: HASH_A, size: 100 }])
  })

  it('torrent queries need path AND size to match', () => {
    assert.deepEqual(idx.queryTorrent(INFOHASH, [{ path: 'show/ep1.mkv', size: 50 }]), [
      { path: 'show/ep1.mkv', size: 50, sha256: HASH_B }
    ])
    assert.deepEqual(idx.queryTorrent(INFOHASH, [{ path: 'show/ep1.mkv', size: 51 }]), [])
    assert.deepEqual(idx.queryTorrent(INFOHASH, [{ path: 'show/ep2.mkv', size: 50 }]), [])
  })

  it('removeByDownload drops entries', () => {
    idx.removeByDownload('d1')
    assert.equal(idx.has(HASH_A), false)
    assert.equal(idx.count, 1)
  })
})

function makeDeps(overrides: Partial<LanServerDeps> = {}): { deps: LanServerDeps; secret: Buffer } {
  const secret = randomBytes(32)
  const index = new LanIndex()
  index.add({
    sha256: HASH_A,
    size: 100,
    name: 'movie.mkv',
    kind: 'video',
    absPath: '/x/movie.mkv',
    downloadId: 'd1',
    infohash: null,
    torrentPath: null
  })
  const deps: LanServerDeps = {
    index,
    privacyMode: () => 'hash',
    peerSecret: (id) => (id === 'peer-0001' ? secret : null),
    instanceId: 'self-1',
    displayName: () => 'DOVIRA-PC-TEST',
    version: '1.9.0',
    onPairInit: () => ({ pubkey: 'pk', sas: '123456' }),
    onPairConfirm: () => true,
    onPairReject: () => true,
    pendingSecret: () => null,
    resolveShare: () => null,
    onShareDownload: () => {},
    onPeerContact: () => {},
    speedCapKBps: () => 0,
    ...overrides
  }
  return { deps, secret }
}

function signed(
  secret: Buffer,
  method: string,
  path: string,
  body: string,
  now: number
): Record<string, string> {
  return {
    'x-dovira-peer': 'peer-0001',
    'x-dovira-ts': String(now),
    'x-dovira-sig': signRequest(secret, method, path, body, now)
  }
}

describe('handleLanRequest', () => {
  const now = 1_700_000_000_000

  it('public IPs get 403 before anything else', () => {
    const { deps } = makeDeps()
    const res = handleLanRequest(
      { method: 'GET', path: '/lan/v1/hello', headers: {}, body: '', remoteIp: '8.8.8.8' },
      deps,
      now
    )
    assert.equal(res.status, 403)
  })

  it('hello reveals only id/name/version', () => {
    const { deps } = makeDeps()
    const res = handleLanRequest(
      { method: 'GET', path: '/lan/v1/hello', headers: {}, body: '', remoteIp: '192.168.0.9' },
      deps,
      now
    )
    assert.equal(res.status, 200)
    assert.deepEqual(Object.keys(res.json as object).sort(), [
      'displayName',
      'instanceId',
      'ok',
      'version'
    ])
  })

  it('unsigned index queries get 401', () => {
    const { deps } = makeDeps()
    const res = handleLanRequest(
      {
        method: 'POST',
        path: '/lan/v1/index/query',
        headers: {},
        body: '{}',
        remoteIp: '192.168.0.9'
      },
      deps,
      now
    )
    assert.equal(res.status, 401)
  })

  it('signed hash query answers without names', () => {
    const { deps, secret } = makeDeps()
    const body = JSON.stringify({ hashes: [HASH_A] })
    const res = handleLanRequest(
      {
        method: 'POST',
        path: '/lan/v1/index/query',
        headers: signed(secret, 'POST', '/lan/v1/index/query', body, now),
        body,
        remoteIp: '192.168.0.9'
      },
      deps,
      now
    )
    assert.equal(res.status, 200)
    const json = res.json as { found: unknown[] }
    assert.deepEqual(json.found, [{ sha256: HASH_A, size: 100 }])
  })

  it('browse is refused in hash mode, served in browse mode', () => {
    const { deps, secret } = makeDeps()
    const headers = signed(secret, 'GET', '/lan/v1/index/list', '', now)
    const req = {
      method: 'GET',
      path: '/lan/v1/index/list',
      headers,
      body: '',
      remoteIp: '192.168.0.9'
    }
    assert.equal(handleLanRequest(req, deps, now).status, 403)
    const browseDeps = { ...deps, privacyMode: () => 'browse' as const }
    const res = handleLanRequest(req, browseDeps, now)
    assert.equal(res.status, 200)
    assert.equal((res.json as { entries: unknown[] }).entries.length, 1)
  })

  it('file endpoint serves ranges and refuses bad ids', () => {
    const { deps, secret } = makeDeps()
    const headers = signed(secret, 'GET', `/lan/v1/file/${HASH_A}`, '', now)
    const res = handleLanRequest(
      {
        method: 'GET',
        path: `/lan/v1/file/${HASH_A}`,
        headers: { ...headers, range: 'bytes=10-19' },
        body: '',
        remoteIp: '192.168.0.9'
      },
      deps,
      now
    )
    assert.equal(res.status, 206)
    assert.deepEqual(res.file?.range, { start: 10, end: 19 })
    const bad = handleLanRequest(
      {
        method: 'GET',
        path: '/lan/v1/file/../../etc/passwd',
        headers: signed(secret, 'GET', '/lan/v1/file/../../etc/passwd', '', now),
        body: '',
        remoteIp: '192.168.0.9'
      },
      deps,
      now
    )
    assert.equal(bad.status, 404)
    const unsat = handleLanRequest(
      {
        method: 'GET',
        path: `/lan/v1/file/${HASH_A}`,
        headers: { ...headers, range: 'bytes=500-' },
        body: '',
        remoteIp: '192.168.0.9'
      },
      deps,
      now
    )
    assert.equal(unsat.status, 416)
  })

  it('share tokens: unknown/expired 404, live token serves', () => {
    const token = newShareToken()
    const { deps } = makeDeps({
      resolveShare: (h) =>
        h === shareTokenHash(token)
          ? { absPath: '/x/movie.mkv', size: 100, name: 'movie.mkv' }
          : null
    })
    const dead = handleLanRequest(
      {
        method: 'GET',
        path: `/share/${newShareToken()}`,
        headers: {},
        body: '',
        remoteIp: '192.168.0.9'
      },
      deps,
      now
    )
    assert.equal(dead.status, 404)
    const live = handleLanRequest(
      { method: 'GET', path: `/share/${token}`, headers: {}, body: '', remoteIp: '192.168.0.9' },
      deps,
      now
    )
    assert.equal(live.status, 200)
    assert.equal(live.file?.shareTokenHash, shareTokenHash(token))
  })
})

describe('LanServer + lanFetchFile (loopback integration)', () => {
  let dir: string
  let server: LanServer
  let port: number
  let secret: Buffer
  const payload = randomBytes(300_000)
  const payloadHash = sha256Hex(payload)

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'dovira-lan-test-'))
    const src = join(dir, 'src.bin')
    writeFileSync(src, payload)
    const made = makeDeps()
    secret = made.secret
    made.deps.index.add({
      sha256: payloadHash,
      size: payload.length,
      name: 'src.bin',
      kind: 'file',
      absPath: src,
      downloadId: 'd9',
      infohash: null,
      torrentPath: null
    })
    server = new LanServer(made.deps)
    port = await server.start(17900, ['127.0.0.1'])
  })

  after(async () => {
    await server.stop()
    rmSync(dir, { recursive: true, force: true })
  })

  it('hello + signed query work over HTTP', async () => {
    const hello = await lanHello('127.0.0.1', port)
    assert.equal(hello?.instanceId, 'self-1')
    const found = await lanQueryHashes(
      { instanceId: 'self-1', host: '127.0.0.1', port },
      'peer-0001',
      secret,
      [payloadHash]
    )
    assert.deepEqual(found, [{ sha256: payloadHash, size: payload.length }])
  })

  it('fetch downloads the whole file byte-identical', async () => {
    const dest = join(dir, 'out.bin')
    const res = await lanFetchFile(
      { instanceId: 'self-1', host: '127.0.0.1', port },
      'peer-0001',
      secret,
      payloadHash,
      payload.length,
      dest,
      { onProgress: () => {}, signal: new AbortController().signal, speedCapBps: 0 }
    )
    assert.equal(res.ok, true)
    assert.deepEqual(readFileSync(dest), payload)
  })

  it('fetch resumes from a partial prefix via Range', async () => {
    const dest = join(dir, 'out2.bin')
    writeFileSync(dest, payload.subarray(0, 120_000))
    let firstProgress = -1
    const res = await lanFetchFile(
      { instanceId: 'self-1', host: '127.0.0.1', port },
      'peer-0001',
      secret,
      payloadHash,
      payload.length,
      dest,
      {
        onProgress: (done) => {
          if (firstProgress < 0) firstProgress = done
        },
        signal: new AbortController().signal,
        speedCapBps: 0
      }
    )
    assert.equal(res.ok, true)
    assert.ok(firstProgress >= 120_000, `resumed at ${firstProgress}`)
    assert.deepEqual(readFileSync(dest), payload)
  })

  it('wrong secret is refused', async () => {
    const dest = join(dir, 'out3.bin')
    const res = await lanFetchFile(
      { instanceId: 'self-1', host: '127.0.0.1', port },
      'peer-0001',
      randomBytes(32),
      payloadHash,
      payload.length,
      dest,
      { onProgress: () => {}, signal: new AbortController().signal, speedCapBps: 0 }
    )
    assert.equal(res.ok, false)
    assert.equal(res.error, 'http-401')
  })
})
