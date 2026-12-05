import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import {
  type ExtCookie,
  MIN_VIDEO_DURATION_SECONDS,
  MIN_VIDEO_HEIGHT,
  MIN_VIDEO_WIDTH,
  formatNetscapeCookies,
  isDownloadableVideo,
  isSupportedUrl,
  pickVideoDownloadUrl
} from '../extension/src/lib.ts'

/**
 * Extracts a top-level `function <name>(...) { ... }` declaration from a
 * TypeScript source string by counting `{` and `}` outside strings, template
 * literals, and comments. Used to pull the MV3 service-worker copies out of
 * `extension/src/background.ts` without bundling or importing `chrome.*` APIs.
 */
function extractFunctionSource(source: string, name: string): string {
  const sigPattern = new RegExp(`(?:^|\\n)\\s*function\\s+${name}\\s*\\(`)
  const match = sigPattern.exec(source)
  if (!match) throw new Error(`Could not find function ${name} in background.ts`)

  const start = match.index + (match[0].startsWith('\n') ? 1 : 0)
  const openBrace = source.indexOf('{', start)
  if (openBrace === -1) throw new Error(`Missing opening brace for ${name}`)

  let depth = 0
  let i = openBrace
  while (i < source.length) {
    const ch = source[i]
    const next = source[i + 1]
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch
      i++
      while (i < source.length) {
        if (source[i] === '\\') {
          i += 2
          continue
        }
        if (source[i] === quote) {
          i++
          break
        }
        i++
      }
      continue
    }
    if (ch === '/' && next === '/') {
      const nl = source.indexOf('\n', i)
      i = nl === -1 ? source.length : nl + 1
      continue
    }
    if (ch === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2)
      i = end === -1 ? source.length : end + 2
      continue
    }
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) return source.slice(start, i + 1)
    }
    i++
  }
  throw new Error(`Unterminated function body for ${name}`)
}

/**
 * Loads `isSupportedUrl` and `formatNetscapeCookies` directly from
 * `extension/src/background.ts` using Node's built-in `stripTypeScriptTypes`
 * and an isolated `node:vm` context (no external dependencies, no Chrome globals).
 */
function loadBackgroundHelpers(): {
  isSupportedUrl: (url: string) => boolean
  formatNetscapeCookies: (cookies: ExtCookie[]) => string
} {
  const here = dirname(fileURLToPath(import.meta.url))
  const bgPath = resolve(here, '../extension/src/background.ts')
  const bgSource = readFileSync(bgPath, 'utf8')

  const isSupportedSrc = stripTypeScriptTypes(extractFunctionSource(bgSource, 'isSupportedUrl'))
  const formatCookiesSrc = stripTypeScriptTypes(
    extractFunctionSource(bgSource, 'formatNetscapeCookies')
  )

  const context = vm.createContext({ URL })
  vm.runInContext(`${isSupportedSrc}\n${formatCookiesSrc}`, context)
  return {
    isSupportedUrl: context.isSupportedUrl as (url: string) => boolean,
    formatNetscapeCookies: context.formatNetscapeCookies as (cookies: ExtCookie[]) => string
  }
}

describe('extension lib — floating button helpers (next-level)', () => {
  it('a real http(s) media URL is sent as-is', () => {
    assert.equal(
      pickVideoDownloadUrl(['https://cdn.example.com/clip.mp4'], 'https://example.com/page'),
      'https://cdn.example.com/clip.mp4'
    )
    assert.equal(
      pickVideoDownloadUrl([null, 'https://cdn.example.com/a.webm?x=1'], 'https://example.com/p'),
      'https://cdn.example.com/a.webm?x=1'
    )
  })

  it('blob: URLs (YouTube etc.) fall back to the page URL', () => {
    assert.equal(
      pickVideoDownloadUrl(
        ['blob:https://www.youtube.com/abc'],
        'https://www.youtube.com/watch?v=x'
      ),
      'https://www.youtube.com/watch?v=x'
    )
  })

  it('no src at all -> page URL', () => {
    assert.equal(
      pickVideoDownloadUrl([null, undefined, ''], 'https://example.com/p'),
      'https://example.com/p'
    )
  })

  it('non-media http URLs are ignored, first real media wins', () => {
    assert.equal(
      pickVideoDownloadUrl(
        ['https://example.com/page.html', 'https://cdn.example.com/a.mp3'],
        'https://example.com/p'
      ),
      'https://cdn.example.com/a.mp3'
    )
  })

  it('thresholds: big enough + long enough -> downloadable', () => {
    assert.equal(isDownloadableVideo({ width: 640, height: 360, duration: 60 }), true)
    assert.equal(isDownloadableVideo({ width: 200, height: 120, duration: 3 }), true)
  })

  it('thresholds: tiny videos are ads/slots, not downloads', () => {
    assert.equal(isDownloadableVideo({ width: 199, height: 360, duration: 60 }), false)
    assert.equal(isDownloadableVideo({ width: 640, height: 119, duration: 60 }), false)
  })

  it('thresholds: clips under 3s are skipped', () => {
    assert.equal(isDownloadableVideo({ width: 640, height: 360, duration: 2.9 }), false)
  })

  it('thresholds: live streams (NaN / Infinity duration) are never skipped', () => {
    assert.equal(isDownloadableVideo({ width: 640, height: 360, duration: NaN }), true)
    assert.equal(isDownloadableVideo({ width: 640, height: 360, duration: Infinity }), true)
  })

  it('threshold constants are the documented values', () => {
    assert.equal(MIN_VIDEO_WIDTH, 200)
    assert.equal(MIN_VIDEO_HEIGHT, 120)
    assert.equal(MIN_VIDEO_DURATION_SECONDS, 3)
  })
})

describe('extension background <-> lib drift guard', () => {
  const bg = loadBackgroundHelpers()

  it('isSupportedUrl matches lib.ts across http, https, magnet, invalid, empty, and oversized URLs', () => {
    const cases: Array<{ label: string; input: string; expected: boolean }> = [
      { label: 'http URL', input: 'http://example.com/file.zip', expected: true },
      {
        label: 'https URL with query and port',
        input: 'https://www.youtube.com:443/watch?v=dQw4w9WgXcQ&t=12',
        expected: true
      },
      {
        label: 'magnet URI',
        input: 'magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567&dn=test',
        expected: true
      },
      {
        label: 'ftp URL (unsupported)',
        input: 'ftp://example.com/archive.tar.gz',
        expected: false
      },
      {
        label: 'file URL (unsupported)',
        input: 'file:///C:/Users/test/video.mp4',
        expected: false
      },
      { label: 'javascript URL (unsupported)', input: 'javascript:alert(1)', expected: false },
      { label: 'data URL (unsupported)', input: 'data:text/plain,hello', expected: false },
      { label: 'chrome URL (unsupported)', input: 'chrome://extensions', expected: false },
      { label: 'malformed URL', input: 'not a url', expected: false },
      { label: 'scheme-only invalid URL', input: 'https://', expected: false },
      { label: 'whitespace string', input: '   ', expected: false },
      { label: 'empty string', input: '', expected: false },
      {
        label: 'max allowed length (4096 chars)',
        input: 'https://example.com/' + 'a'.repeat(4096 - 'https://example.com/'.length),
        expected: true
      },
      {
        label: 'oversized URL (4097 chars)',
        input: 'https://example.com/' + 'a'.repeat(4097 - 'https://example.com/'.length),
        expected: false
      }
    ]

    for (const c of cases) {
      const libOut = isSupportedUrl(c.input)
      const bgOut = bg.isSupportedUrl(c.input)
      assert.equal(bgOut, libOut, `drift in isSupportedUrl for ${c.label}`)
      assert.equal(libOut, c.expected, `unexpected result for ${c.label}`)
    }

    const nonString = null as unknown as string
    assert.equal(bg.isSupportedUrl(nonString), isSupportedUrl(nonString))
    assert.equal(isSupportedUrl(nonString), false)
  })

  it('formatNetscapeCookies matches lib.ts across host-only, HttpOnly, expiry, and multi-domain sets', () => {
    const sets: Array<{ label: string; cookies: ExtCookie[] }> = [
      { label: 'empty cookie list', cookies: [] },
      {
        label: 'host-only cookie emits #HttpOnly_ prefix',
        cookies: [
          {
            domain: 'example.com',
            hostOnly: true,
            path: '/',
            secure: true,
            expirationDate: 1800000000,
            name: 'SID',
            value: 'abc123'
          }
        ]
      },
      {
        label: 'domain cookie (hostOnly false) without expiry',
        cookies: [
          {
            domain: '.example.com',
            hostOnly: false,
            path: '/watch',
            secure: false,
            name: 'PREF',
            value: 'tz=UTC'
          }
        ]
      },
      {
        label: 'fractional expiry and default empty path',
        cookies: [
          {
            domain: '.video.example.org',
            hostOnly: false,
            path: '',
            secure: true,
            expirationDate: 1750000123.987,
            name: 'session',
            value: 'tok_xyz'
          },
          {
            domain: 'auth.example.org',
            hostOnly: true,
            path: '/api',
            secure: false,
            expirationDate: 0,
            name: 'csrf',
            value: 'val0'
          }
        ]
      },
      {
        label: 'multiple domains and invalid control-char/empty-name cookies skipped',
        cookies: [
          {
            domain: '.youtube.com',
            hostOnly: false,
            path: '/',
            secure: true,
            expirationDate: 1900000000,
            name: 'YSC',
            value: '12345'
          },
          {
            domain: 'accounts.google.com',
            hostOnly: true,
            path: '/',
            secure: true,
            name: 'LSID',
            value: 'secret'
          },
          {
            domain: '.bad.example',
            hostOnly: false,
            path: '/',
            secure: false,
            name: '',
            value: 'ignored'
          },
          {
            domain: '.bad.example',
            hostOnly: false,
            path: '/',
            secure: false,
            name: 'bad\tname',
            value: 'ignored'
          },
          {
            domain: '.bad.example',
            hostOnly: false,
            path: '/',
            secure: false,
            name: 'badval',
            value: 'line1\nline2'
          }
        ]
      }
    ]

    for (const s of sets) {
      const libOut = formatNetscapeCookies(s.cookies)
      const bgOut = bg.formatNetscapeCookies(s.cookies)
      assert.equal(bgOut, libOut, `drift in formatNetscapeCookies for ${s.label}`)
      assert.ok(libOut.startsWith('# Netscape HTTP Cookie File\n'))
    }
  })
})
