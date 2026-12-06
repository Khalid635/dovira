import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import { buildWebhookEvent, sendWebhook } from '../src/main/webhook.ts'
import type { DownloadInfo } from '../src/main/types.ts'

function fakeInfo(over: Partial<DownloadInfo> = {}): DownloadInfo {
  return {
    id: 'dl-1',
    url: 'https://example.com/file.zip',
    filename: 'file.zip',
    savePath: 'C:\\Downloads\\file.zip',
    totalBytes: 1234,
    doneBytes: 1234,
    category: 'Archives',
    errorCode: null,
    ...over
  } as DownloadInfo
}

describe('buildWebhookEvent', () => {
  it('builds a completed event with no secrets', () => {
    const e = buildWebhookEvent(fakeInfo(), 'download.completed')
    assert.equal(e.event, 'download.completed')
    assert.equal(e.id, 'dl-1')
    assert.equal(e.filename, 'file.zip')
    assert.equal(e.sizeBytes, 1234)
    assert.equal(e.path, 'C:\\Downloads\\file.zip')
    assert.equal(e.category, 'Archives')
    assert.equal(e.error, null)
    assert.ok(!Number.isNaN(Date.parse(e.timestamp)))
  })

  it('falls back to doneBytes and carries the error code', () => {
    const e = buildWebhookEvent(
      fakeInfo({ totalBytes: 0, doneBytes: 500, errorCode: 'network' }),
      'download.failed'
    )
    assert.equal(e.sizeBytes, 500)
    assert.equal(e.error, 'network')
  })
})

describe('sendWebhook', () => {
  let server: Server
  let url: string
  let received: string[] = []
  let failFirst = false

  before(async () => {
    server = createServer((req, res) => {
      let body = ''
      req.on('data', (c) => (body += c))
      req.on('end', () => {
        received.push(body)
        if (failFirst && received.length === 1) {
          res.writeHead(500).end()
        } else {
          res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}')
        }
      })
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    const addr = server.address()
    url = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}/hook`
  })

  after(async () => {
    await new Promise<void>((r) => server.close(() => r()))
  })

  it('POSTs the JSON event and reports success', async () => {
    received = []
    failFirst = false
    const ok = await sendWebhook(url, buildWebhookEvent(fakeInfo(), 'download.completed'))
    assert.equal(ok, true)
    assert.equal(received.length, 1)
    const parsed = JSON.parse(received[0]) as { event: string; id: string }
    assert.equal(parsed.event, 'download.completed')
    assert.equal(parsed.id, 'dl-1')
  })

  it('retries once after a 500', async () => {
    received = []
    failFirst = true
    const ok = await sendWebhook(url, buildWebhookEvent(fakeInfo(), 'download.failed'))
    assert.equal(ok, true)
    assert.equal(received.length, 2)
  })

  it('empty URL is a no-op false', async () => {
    assert.equal(await sendWebhook('', buildWebhookEvent(fakeInfo(), 'download.completed')), false)
  })
})
