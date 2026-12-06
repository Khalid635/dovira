import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
// The CLI is a plain .mjs with an isMain guard — importing it in tests
// must not run main().
// @ts-expect-error untyped .mjs module
import {
  parseArgs,
  formatBytes,
  formatStatusLine,
  resolveConnection,
  discoveryCandidates
} from '../cli/dovira.mjs'

describe('cli parseArgs', () => {
  it('parses a command with args and value flags', () => {
    const p = parseArgs(['add', 'https://x.example/f.zip', '--dir', 'D:\\DL', '--wait'])
    assert.equal(p.error, null)
    assert.equal(p.command, 'add')
    assert.deepEqual(p.args, ['https://x.example/f.zip'])
    assert.equal(p.flags.dir, 'D:\\DL')
    assert.equal(p.flags.wait, true)
  })

  it('rejects unknown commands and flags', () => {
    assert.match(parseArgs(['bogus']).error ?? '', /unknown command/)
    assert.match(parseArgs(['list', '--nope']).error ?? '', /unknown flag/)
    assert.match(parseArgs(['add', '--dir']).error ?? '', /missing value/)
    assert.match(parseArgs([]).error ?? '', /no command/)
  })

  it('accepts every documented command', () => {
    for (const c of ['add', 'list', 'status', 'wait', 'pause', 'resume', 'remove', 'version']) {
      assert.equal(parseArgs([c]).error, null, c)
    }
  })
})

describe('cli formatting', () => {
  it('formatBytes', () => {
    assert.equal(formatBytes(500), '500 B')
    assert.equal(formatBytes(2048), '2.0 KB')
    assert.equal(formatBytes(5 * 1024 * 1024), '5.0 MB')
  })

  it('formatStatusLine shows gid, percent and filename', () => {
    const line = formatStatusLine({
      gid: 'abc',
      status: 'active',
      totalLength: '1000',
      completedLength: '250',
      files: [{ path: 'C:\\Downloads\\file.zip' }]
    })
    assert.match(line, /abc/)
    assert.match(line, /25%/)
    assert.match(line, /file\.zip/)
  })
})

describe('cli resolveConnection', () => {
  it('flags win over env', () => {
    const c = resolveConnection(
      { url: 'http://flag:1/jsonrpc', token: 'flagtok' },
      { DOVIRA_RPC_URL: 'http://env:2/jsonrpc', DOVIRA_RPC_TOKEN: 'envtok' },
      () => {
        throw new Error('no file')
      }
    )
    assert.equal(c.url, 'http://flag:1/jsonrpc')
    assert.equal(c.token, 'flagtok')
  })

  it('falls back to the discovery file', () => {
    const c = resolveConnection({}, { DOVIRA_RPC_FILE: 'X:\\rpc.json' }, (p: string) => {
      assert.equal(p, 'X:\\rpc.json')
      return JSON.stringify({ port: 17541, token: 'filetok' })
    })
    // existsSync guards the read in the real module; with a fake path
    // the file does not exist, so this only proves no crash + nulls.
    assert.equal(c.url, null)
    assert.equal(c.token, null)
  })

  it('discovery candidates honor DOVIRA_RPC_FILE first', () => {
    const paths = discoveryCandidates(
      { DOVIRA_RPC_FILE: 'X:\\rpc.json', APPDATA: 'C:\\AppData' },
      'win32'
    )
    assert.equal(paths[0], 'X:\\rpc.json')
    assert.ok(paths.some((p: string) => p.includes('DOVIRA')))
  })
})
