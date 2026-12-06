import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  handleRpcBody,
  RateLimiter,
  type RpcDeps,
  type RpcQueuePort,
  type RpcStatusShape
} from '../src/main/rpcServer.ts'

const TOKEN = 'test-token-123'

function fakeQueue(): RpcQueuePort & { added: string[][] } {
  const rows = new Map<string, RpcStatusShape>()
  const added: string[][] = []
  return {
    added,
    async addUri(uris) {
      added.push(uris)
      const gid = `gid-${added.length}`
      rows.set(gid, {
        gid,
        status: 'active',
        totalLength: 1000,
        completedLength: 250,
        downloadSpeed: 100,
        files: [{ path: 'C:\\Downloads\\f.zip', length: 1000 }]
      })
      return gid
    },
    tellStatus: (gid) => rows.get(gid) ?? null,
    listActive: () => [...rows.values()],
    listWaiting: () => [],
    pause: (gid) => rows.has(gid),
    unpause: (gid) => rows.has(gid),
    remove: (gid) => rows.delete(gid),
    pauseAll: () => {},
    unpauseAll: () => {},
    globalStat: () => ({ downloadSpeed: 100, numActive: rows.size, numWaiting: 0, numStopped: 0 })
  }
}

function deps(q: RpcQueuePort): RpcDeps {
  return { queue: q, token: TOKEN, version: '1.8.0' }
}

interface RpcReply {
  result?: unknown
  error?: { code: number; message: string }
}

async function call(body: unknown, bearer: string | null, d: RpcDeps): Promise<RpcReply> {
  return (await handleRpcBody(body, bearer, d)) as RpcReply
}

describe('RPC auth', () => {
  it('rejects a missing token', async () => {
    const r = await call(
      { jsonrpc: '2.0', id: 1, method: 'aria2.getVersion', params: [] },
      null,
      deps(fakeQueue())
    )
    assert.equal(r.error?.message, 'Unauthorized')
  })

  it('rejects a wrong token', async () => {
    const r = await call(
      { jsonrpc: '2.0', id: 1, method: 'aria2.getVersion', params: [] },
      'nope',
      deps(fakeQueue())
    )
    assert.equal(r.error?.message, 'Unauthorized')
  })

  it('accepts Bearer and aria2 token: params', async () => {
    const q = fakeQueue()
    const viaBearer = await call(
      { jsonrpc: '2.0', id: 1, method: 'aria2.getVersion', params: [] },
      TOKEN,
      deps(q)
    )
    assert.equal((viaBearer.result as { version: string }).version, '1.8.0')
    const viaParam = await call(
      { jsonrpc: '2.0', id: 2, method: 'aria2.getVersion', params: [`token:${TOKEN}`] },
      null,
      deps(q)
    )
    assert.equal((viaParam.result as { version: string }).version, '1.8.0')
  })
})

describe('RPC methods', () => {
  it('addUri → tellStatus round-trip with aria2 string numbers', async () => {
    const q = fakeQueue()
    const add = await call(
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'aria2.addUri',
        params: [['https://x.example/f.zip'], { dir: 'D:\\DL' }]
      },
      TOKEN,
      deps(q)
    )
    const gid = add.result as string
    assert.equal(gid, 'gid-1')
    assert.deepEqual(q.added, [['https://x.example/f.zip']])
    const st = await call(
      { jsonrpc: '2.0', id: 2, method: 'aria2.tellStatus', params: [gid] },
      TOKEN,
      deps(q)
    )
    const result = st.result as { status: string; totalLength: string; completedLength: string }
    assert.equal(result.status, 'active')
    assert.equal(result.totalLength, '1000')
    assert.equal(result.completedLength, '250')
  })

  it('addUri without URIs errors', async () => {
    const r = await call(
      { jsonrpc: '2.0', id: 1, method: 'aria2.addUri', params: [[]] },
      TOKEN,
      deps(fakeQueue())
    )
    assert.ok(r.error)
  })

  it('unknown gid and unknown method error with codes', async () => {
    const q = fakeQueue()
    const missing = await call(
      { jsonrpc: '2.0', id: 1, method: 'aria2.tellStatus', params: ['nope'] },
      TOKEN,
      deps(q)
    )
    assert.match(missing.error?.message ?? '', /not found/)
    const bad = await call(
      { jsonrpc: '2.0', id: 2, method: 'aria2.bogus', params: [] },
      TOKEN,
      deps(q)
    )
    assert.equal(bad.error?.code, -32601)
  })

  it('pause/unpause/remove and global stat', async () => {
    const q = fakeQueue()
    await call(
      { jsonrpc: '2.0', id: 1, method: 'aria2.addUri', params: [['https://x.example/a']] },
      TOKEN,
      deps(q)
    )
    const pause = await call(
      { jsonrpc: '2.0', id: 2, method: 'aria2.pause', params: ['gid-1'] },
      TOKEN,
      deps(q)
    )
    assert.equal(pause.result, 'OK')
    const stat = await call(
      { jsonrpc: '2.0', id: 3, method: 'aria2.getGlobalStat', params: [] },
      TOKEN,
      deps(q)
    )
    assert.equal((stat.result as { numActive: string }).numActive, '1')
    const rm = await call(
      { jsonrpc: '2.0', id: 4, method: 'aria2.remove', params: ['gid-1'] },
      TOKEN,
      deps(q)
    )
    assert.equal(rm.result, 'OK')
  })

  it('batch bodies and system.multicall', async () => {
    const q = fakeQueue()
    const batch = (await handleRpcBody(
      [
        { jsonrpc: '2.0', id: 1, method: 'aria2.getVersion', params: [] },
        { jsonrpc: '2.0', id: 2, method: 'aria2.getVersion', params: [] }
      ],
      TOKEN,
      deps(q)
    )) as RpcReply[]
    assert.equal(batch.length, 2)
    assert.ok(batch.every((r) => r.result))

    const multi = await call(
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'system.multicall',
        params: [[{ methodName: 'aria2.getVersion', params: [`token:${TOKEN}`] }]]
      },
      null,
      deps(q)
    )
    const results = multi.result as unknown[]
    assert.equal(results.length, 1)
    assert.ok(Array.isArray(results[0]))
  })

  it('garbage body is a parse error', async () => {
    const r = await call('hello', TOKEN, deps(fakeQueue()))
    assert.equal(r.error?.code, -32700)
  })
})

describe('RateLimiter', () => {
  it('allows up to the limit inside the window, then blocks', () => {
    const rl = new RateLimiter(3, 60_000)
    assert.equal(rl.allow(1000), true)
    assert.equal(rl.allow(1001), true)
    assert.equal(rl.allow(1002), true)
    assert.equal(rl.allow(1003), false)
    // After the window slides past, hits expire.
    assert.equal(rl.allow(1000 + 60_001), true)
  })
})
