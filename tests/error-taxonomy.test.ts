import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  classifyDownloadError,
  httpStatusFromMessage,
  isBareOriginUrl,
  TAXONOMY_CODES
} from '../src/main/util/errorTaxonomy.ts'
import { ACTION_BY_CODE, errorAction } from '../src/renderer/src/util/errorActions.ts'
import { errorKey } from '../src/renderer/src/util/format.ts'

const here = dirname(fileURLToPath(import.meta.url))
const en = JSON.parse(
  readFileSync(join(here, '../src/renderer/src/i18n/en.json'), 'utf-8')
) as Record<string, string>

describe('error taxonomy (v1.6)', () => {
  it('maps aria2 errorCodes to categories', () => {
    assert.equal(classifyDownloadError({ raw: '', aria2Code: '3' }).category, 'http-404')
    assert.equal(classifyDownloadError({ raw: '', aria2Code: '4' }).code, 'not-found')
    assert.equal(classifyDownloadError({ raw: '', aria2Code: '9' }).category, 'disk-full')
    assert.equal(classifyDownloadError({ raw: '', aria2Code: '9' }).action, 'free-space')
    assert.equal(classifyDownloadError({ raw: '', aria2Code: '13' }).category, 'name-conflict')
    assert.equal(classifyDownloadError({ raw: '', aria2Code: '15' }).category, 'permission')
    assert.equal(classifyDownloadError({ raw: '', aria2Code: '24' }).category, 'auth')
    assert.equal(classifyDownloadError({ raw: '', aria2Code: '28' }).category, 'engine-missing')
    assert.equal(classifyDownloadError({ raw: '', aria2Code: '32' }).category, 'checksum-mismatch')
    assert.equal(classifyDownloadError({ raw: '', aria2Code: '2' }).category, 'timeout')
    assert.equal(
      classifyDownloadError({ raw: '', aria2Code: '19' }).category,
      'network-unreachable'
    )
    assert.equal(classifyDownloadError({ raw: '', aria2Code: '10' }).category, 'resume-mismatch')
  })

  it('marks permanent failures so they never auto-retry', () => {
    for (const code of ['3', '9', '13', '15', '24', '32']) {
      assert.equal(classifyDownloadError({ raw: '', aria2Code: code }).permanent, true, code)
    }
    for (const code of ['2', '5', '6', '19', '21', '22']) {
      assert.equal(classifyDownloadError({ raw: '', aria2Code: code }).permanent, false, code)
    }
  })

  it('aria2 code wins over a misleading message', () => {
    const r = classifyDownloadError({ raw: 'Network problem occurred', aria2Code: '9' })
    assert.equal(r.category, 'disk-full')
  })

  it('HTTP status beats vague aria2 codes (live 403 case)', () => {
    // Real aria2 output for an HTTP 403: errorCode 22, status in text.
    const r = classifyDownloadError({
      raw: 'The response status is not successful. status=403',
      aria2Code: '22'
    })
    assert.equal(r.code, 'forbidden')
    assert.equal(r.permanent, true)
    assert.equal(r.action, 'cookies')
    const nf = classifyDownloadError({
      raw: 'The response status is not successful. status=404',
      aria2Code: '22'
    })
    assert.equal(nf.code, 'not-found')
    // A precise aria2 code still wins over the message status.
    const disk = classifyDownloadError({ raw: 'status=403', aria2Code: '9' })
    assert.equal(disk.code, 'no-space')
  })

  it('classifies HTTP statuses only with HTTP context', () => {
    assert.equal(httpStatusFromMessage('HTTP Error 404: Not Found'), 404)
    assert.equal(httpStatusFromMessage('HTTP/1.1 410 Gone'), 410)
    assert.equal(httpStatusFromMessage('status code: 403'), 403)
    assert.equal(httpStatusFromMessage('Server returned 503 Service Unavailable'), 503)
    // Bare numbers inside ids/names are not statuses.
    assert.equal(httpStatusFromMessage('video 404xyz failed'), null)
    assert.equal(httpStatusFromMessage('downloading 1404 bytes'), null)
  })

  it('maps HTTP statuses to categories with actions', () => {
    const nf = classifyDownloadError({ raw: 'ERROR: HTTP Error 404: Not Found' })
    assert.equal(nf.code, 'not-found')
    assert.equal(nf.action, 'relink')
    assert.equal(nf.permanent, true)
    const gone = classifyDownloadError({ raw: 'HTTP Error 410: Gone' })
    assert.equal(gone.code, 'gone')
    const forb = classifyDownloadError({ raw: 'HTTP Error 403: Forbidden' })
    assert.equal(forb.code, 'forbidden')
    assert.equal(forb.action, 'cookies')
    const srv = classifyDownloadError({ raw: 'HTTP Error 503: Service Unavailable' })
    assert.equal(srv.code, 'network')
    assert.equal(srv.permanent, false)
  })

  it('a webpage-download failure is network, never login-required', () => {
    // The v1.5 bug: "webpage" contains "age", which the old matcher
    // read as an age gate.
    const r = classifyDownloadError({
      raw: 'ERROR: Unable to download webpage: <urlopen error [Errno 11001] getaddrinfo failed>'
    })
    assert.equal(r.code, 'network')
    assert.equal(r.permanent, false)
  })

  it('codeOverride is respected (yt-dlp path)', () => {
    const r = classifyDownloadError({ raw: 'anything', codeOverride: 'login-required' })
    assert.equal(r.code, 'login-required')
    assert.equal(r.action, 'cookies')
    assert.equal(r.permanent, true)
  })

  it('keeps the raw message for the drawer details', () => {
    const raw = 'ERROR: HTTP Error 404: Not Found'
    assert.equal(classifyDownloadError({ raw }).raw, raw)
  })

  it('bare-origin: a site homepage classifies as unsupported/check-link, permanent', () => {
    const r = classifyDownloadError({ raw: 'site homepage', codeOverride: 'bare-origin' })
    assert.equal(r.code, 'bare-origin')
    assert.equal(r.category, 'unsupported')
    assert.equal(r.action, 'check-link')
    assert.equal(r.permanent, true)
  })

  it('isBareOriginUrl: origins yes, video pages no', () => {
    assert.equal(isBareOriginUrl('https://www.facebook.com/'), true)
    assert.equal(isBareOriginUrl('https://www.youtube.com'), true)
    assert.equal(isBareOriginUrl('https://example.com/'), true)
    assert.equal(isBareOriginUrl('https://www.facebook.com/watch?v=1'), false)
    assert.equal(isBareOriginUrl('https://example.com/?v=1'), false)
    assert.equal(isBareOriginUrl('magnet:?xt=urn:btih:abc'), false)
    assert.equal(isBareOriginUrl('not a url'), false)
  })

  it('renderer parity: every taxonomy code has an action + message', () => {
    for (const code of TAXONOMY_CODES) {
      assert.ok(code in ACTION_BY_CODE, `no renderer action for ${code}`)
      assert.equal(errorAction(code), ACTION_BY_CODE[code])
      const key = errorKey(code)
      assert.ok(key in en, `no en message for ${code} (${key})`)
    }
  })
})
