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
  isBareOriginUrl,
  isDownloadableVideo,
  isSpaVideoHost,
  isSupportedUrl,
  isTrustedUserClick,
  isVideoPageUrl,
  pickSniffedMediaUrl,
  pickVideoDownloadUrl,
  resolveVideoPageUrl,
  videoPageUrlRank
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

describe('extension lib — takeover URL resolution (2026-12-06 FB origin bug)', () => {
  it('bare origins are detected on every host', () => {
    assert.equal(isBareOriginUrl('https://www.facebook.com/'), true)
    assert.equal(isBareOriginUrl('https://www.facebook.com'), true)
    assert.equal(isBareOriginUrl('https://www.youtube.com/'), true)
    assert.equal(isBareOriginUrl('https://example.com/'), true)
    assert.equal(isBareOriginUrl('https://www.facebook.com/watch?v=1'), false)
    assert.equal(isBareOriginUrl('https://example.com/?v=1'), false)
    assert.equal(isBareOriginUrl('blob:https://www.facebook.com/x'), false)
    assert.equal(isBareOriginUrl('not a url'), false)
  })

  it('video page patterns per site family', () => {
    const yes = [
      'https://www.facebook.com/watch?v=123456',
      'https://www.facebook.com/reel/987654',
      'https://www.facebook.com/LiveShopping/videos/123456',
      'https://www.facebook.com/share/r/abc123/',
      'https://www.facebook.com/share/v/abc123/',
      'https://fb.watch/abc123/',
      'https://www.instagram.com/reel/Cxyz/',
      'https://www.instagram.com/p/Cxyz/',
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      'https://www.youtube.com/shorts/abc123',
      'https://www.youtube.com/live/abc123',
      'https://youtu.be/dQw4w9WgXcQ',
      'https://www.tiktok.com/@user/video/7300000000000000000',
      'https://x.com/user/status/1700000000000000000',
      'https://www.reddit.com/r/videos/comments/abc123/title/',
      'https://vimeo.com/123456789',
      'https://www.dailymotion.com/video/x8abc',
      'https://www.twitch.tv/videos/123456789',
      'https://example.com/articles/story'
    ]
    for (const u of yes) assert.equal(isVideoPageUrl(u), true, u)
    const no = [
      'https://www.facebook.com/',
      'https://www.facebook.com/LiveShopping',
      'https://www.instagram.com/',
      'https://www.instagram.com/explore/',
      'https://www.youtube.com/',
      'https://www.youtube.com/feed/subscriptions',
      'https://www.tiktok.com/',
      'https://www.tiktok.com/@user',
      'https://x.com/home',
      'https://www.reddit.com/',
      'https://example.com/'
    ]
    for (const u of no) assert.equal(isVideoPageUrl(u), false, u)
  })

  it('SPA hosts are recognized', () => {
    assert.equal(isSpaVideoHost('https://www.facebook.com/'), true)
    assert.equal(isSpaVideoHost('https://m.youtube.com/watch?v=1'), true)
    assert.equal(isSpaVideoHost('https://example.com/watch'), false)
  })

  it('FB reel overlay at the bare origin resolves the reel anchor (acceptance)', () => {
    assert.equal(
      resolveVideoPageUrl({
        pageUrl: 'https://www.facebook.com/',
        anchorHrefs: ['https://www.facebook.com/reel/987654321']
      }),
      'https://www.facebook.com/reel/987654321'
    )
  })

  it('FB feed with several videos resolves the clicked card (nearest anchor first)', () => {
    assert.equal(
      resolveVideoPageUrl({
        pageUrl: 'https://www.facebook.com/',
        anchorHrefs: [
          'https://www.facebook.com/LiveShopping/videos/222',
          'https://www.facebook.com/OtherPage/videos/111',
          'https://www.facebook.com/reel/333'
        ]
      }),
      'https://www.facebook.com/LiveShopping/videos/222'
    )
  })

  it('FB watch page trusts its own URL; share links resolve', () => {
    assert.equal(
      resolveVideoPageUrl({ pageUrl: 'https://www.facebook.com/watch?v=42' }),
      'https://www.facebook.com/watch?v=42'
    )
    assert.equal(
      resolveVideoPageUrl({
        pageUrl: 'https://www.facebook.com/',
        anchorHrefs: ['https://www.facebook.com/share/r/xyz789/']
      }),
      'https://www.facebook.com/share/r/xyz789/'
    )
  })

  it('FB feed post permalinks are video pages (posts/permalink/story/share-p)', () => {
    const yes = [
      'https://www.facebook.com/SomePage/posts/123456789',
      'https://www.facebook.com/SomePage/posts/pfbid0AbCdEf123',
      'https://www.facebook.com/groups/123456/posts/789012',
      'https://www.facebook.com/groups/123456/permalink/789012/',
      'https://www.facebook.com/story.php?story_fbid=111222&id=333444',
      'https://www.facebook.com/permalink.php?story_fbid=111222&id=333444',
      'https://www.facebook.com/share/p/abc123/'
    ]
    for (const u of yes) assert.equal(isVideoPageUrl(u), true, u)
    const no = [
      'https://www.facebook.com/SomePage/posts',
      'https://www.facebook.com/SomePage/about',
      'https://www.facebook.com/groups/123456',
      'https://www.facebook.com/story.php?id=333444',
      'https://www.facebook.com/photo.php?fbid=111222'
    ]
    for (const u of no) assert.equal(isVideoPageUrl(u), false, u)
  })

  it('videoPageUrlRank: direct video links outrank post permalinks', () => {
    assert.equal(videoPageUrlRank('https://www.facebook.com/Page/videos/222'), 0)
    assert.equal(videoPageUrlRank('https://www.facebook.com/watch?v=42'), 0)
    assert.equal(videoPageUrlRank('https://www.facebook.com/reel/987'), 0)
    assert.equal(videoPageUrlRank('https://www.facebook.com/Page/posts/123'), 1)
    assert.equal(videoPageUrlRank('https://www.facebook.com/story.php?story_fbid=1&id=2'), 1)
    assert.equal(videoPageUrlRank('https://www.facebook.com/Page'), null)
    assert.equal(videoPageUrlRank('https://www.facebook.com/'), null)
    assert.equal(videoPageUrlRank('https://www.youtube.com/watch?v=abc'), 0)
    assert.equal(videoPageUrlRank('https://example.com/story'), 0)
    assert.equal(videoPageUrlRank('https://example.com/'), null)
  })

  it('FB feed: clicked post permalink beats a neighbor direct video link', () => {
    assert.equal(
      resolveVideoPageUrl({
        pageUrl: 'https://www.facebook.com/',
        postAnchorHrefs: ['https://www.facebook.com/PageA/posts/pfbidA'],
        anchorHrefs: ['https://www.facebook.com/PageB/videos/222']
      }),
      'https://www.facebook.com/PageA/posts/pfbidA'
    )
  })

  it('FB feed: within the clicked post, /videos/ beats /posts/', () => {
    assert.equal(
      resolveVideoPageUrl({
        pageUrl: 'https://www.facebook.com/',
        postAnchorHrefs: [
          'https://www.facebook.com/PageB/posts/pfbidB',
          'https://www.facebook.com/PageB/videos/222'
        ]
      }),
      'https://www.facebook.com/PageB/videos/222'
    )
  })

  it('FB feed: posts-only and story.php permalinks resolve; post page trusts itself', () => {
    assert.equal(
      resolveVideoPageUrl({
        pageUrl: 'https://www.facebook.com/',
        postAnchorHrefs: ['https://www.facebook.com/PageA/posts/pfbidA']
      }),
      'https://www.facebook.com/PageA/posts/pfbidA'
    )
    assert.equal(
      resolveVideoPageUrl({
        pageUrl: 'https://www.facebook.com/',
        postAnchorHrefs: ['https://www.facebook.com/story.php?story_fbid=333&id=444']
      }),
      'https://www.facebook.com/story.php?story_fbid=333&id=444'
    )
    assert.equal(
      resolveVideoPageUrl({ pageUrl: 'https://www.facebook.com/PageA/posts/pfbidA' }),
      'https://www.facebook.com/PageA/posts/pfbidA'
    )
  })

  it('FB data-video-id builds a watch URL when no anchor exists', () => {
    assert.equal(
      resolveVideoPageUrl({ pageUrl: 'https://www.facebook.com/', dataVideoId: '555000111' }),
      'https://www.facebook.com/watch?v=555000111'
    )
  })

  it('root-only pages resolve to null (no-send, never a bare origin)', () => {
    assert.equal(resolveVideoPageUrl({ pageUrl: 'https://www.facebook.com/' }), null)
    assert.equal(resolveVideoPageUrl({ pageUrl: 'https://www.instagram.com/' }), null)
    assert.equal(resolveVideoPageUrl({ pageUrl: 'https://example.com/' }), null)
    assert.equal(
      resolveVideoPageUrl({
        pageUrl: 'https://www.facebook.com/',
        anchorHrefs: ['https://www.facebook.com/LiveShopping', 'https://www.youtube.com/watch?v=1']
      }),
      null
    )
  })

  it('IG reel modal, YT shorts, TikTok, X resolve from anchors at SPA roots', () => {
    assert.equal(
      resolveVideoPageUrl({
        pageUrl: 'https://www.instagram.com/',
        anchorHrefs: ['https://www.instagram.com/reel/Cabc/']
      }),
      'https://www.instagram.com/reel/Cabc/'
    )
    assert.equal(
      resolveVideoPageUrl({
        pageUrl: 'https://www.youtube.com/',
        anchorHrefs: ['https://www.youtube.com/shorts/xyz']
      }),
      'https://www.youtube.com/shorts/xyz'
    )
    assert.equal(
      resolveVideoPageUrl({
        pageUrl: 'https://www.tiktok.com/',
        anchorHrefs: ['https://www.tiktok.com/@chef/video/7311111111111111111']
      }),
      'https://www.tiktok.com/@chef/video/7311111111111111111'
    )
    assert.equal(
      resolveVideoPageUrl({
        pageUrl: 'https://x.com/home',
        anchorHrefs: ['https://x.com/user/status/1700000000000000001']
      }),
      'https://x.com/user/status/1700000000000000001'
    )
  })

  it('og:url and canonical fill in when anchors are absent', () => {
    assert.equal(
      resolveVideoPageUrl({
        pageUrl: 'https://www.facebook.com/',
        ogUrl: 'https://www.facebook.com/watch?v=777'
      }),
      'https://www.facebook.com/watch?v=777'
    )
    assert.equal(
      resolveVideoPageUrl({
        pageUrl: 'https://example.com/',
        canonicalUrl: 'https://example.com/videos/story'
      }),
      'https://example.com/videos/story'
    )
  })

  it('generic pages keep the page URL; cross-site anchors are ignored', () => {
    assert.equal(
      resolveVideoPageUrl({ pageUrl: 'https://example.com/articles/story' }),
      'https://example.com/articles/story'
    )
    assert.equal(
      resolveVideoPageUrl({
        pageUrl: 'https://www.facebook.com/',
        anchorHrefs: ['https://www.instagram.com/reel/Cabc/']
      }),
      null
    )
  })

  it('pickVideoDownloadUrl never returns a bare origin', () => {
    assert.equal(
      pickVideoDownloadUrl(['blob:https://www.facebook.com/x'], 'https://www.facebook.com/'),
      null
    )
    assert.equal(pickVideoDownloadUrl([null], 'https://www.youtube.com/'), null)
    assert.equal(
      pickVideoDownloadUrl(['https://cdn.example.com/clip.mp4'], 'https://www.facebook.com/'),
      'https://cdn.example.com/clip.mp4'
    )
  })

  it('sniffed fallback prefers manifests, then video, most recent first', () => {
    const res = [
      { url: 'https://cdn.example.com/seg1.ts', kind: 'segment', lastSeenAt: 300 },
      { url: 'https://cdn.example.com/movie.mp4', kind: 'video', lastSeenAt: 200 },
      { url: 'https://cdn.example.com/master.m3u8', kind: 'hls', lastSeenAt: 100 },
      { url: 'https://cdn.example.com/poster.jpg', kind: 'image', lastSeenAt: 400 }
    ]
    assert.equal(pickSniffedMediaUrl(res), 'https://cdn.example.com/master.m3u8')
    assert.equal(
      pickSniffedMediaUrl(res.filter((r) => r.kind !== 'hls')),
      'https://cdn.example.com/movie.mp4'
    )
    assert.equal(pickSniffedMediaUrl([]), null)
    assert.equal(
      pickSniffedMediaUrl([
        { url: 'https://cdn.example.com/a.mp4', kind: 'video', lastSeenAt: 1 },
        { url: 'https://cdn.example.com/b.mp4', kind: 'video', lastSeenAt: 2 }
      ]),
      'https://cdn.example.com/b.mp4'
    )
  })
})

describe('isTrustedUserClick (synthetic-click guard)', () => {
  it('accepts a real user click', () => {
    assert.equal(isTrustedUserClick({ isTrusted: true }), true)
  })

  it('rejects a synthetic click dispatched by page JavaScript', () => {
    assert.equal(isTrustedUserClick({ isTrusted: false }), false)
  })

  it('rejects events without a trusted flag', () => {
    assert.equal(isTrustedUserClick({}), false)
    assert.equal(isTrustedUserClick({ isTrusted: undefined }), false)
  })
})

describe('extension content/background <-> lib resolution drift guard', () => {
  function loadContentHelpers(): {
    isBareOriginUrl: (u: string) => boolean
    isVideoPageUrl: (u: string) => boolean
    resolveVideoPageUrl: (c: unknown) => string | null
  } {
    const here = dirname(fileURLToPath(import.meta.url))
    const source = readFileSync(resolve(here, '../extension/src/content.ts'), 'utf8')
    const names = [
      'isTrustedUserClick',
      'isBareOriginUrl',
      'hostFamily',
      'hostIs',
      'isSpaVideoHost',
      'videoPageUrlRank',
      'isVideoPageUrl',
      'sameSiteFamily',
      'resolveVideoPageUrl'
    ]
    const code = names.map((n) => stripTypeScriptTypes(extractFunctionSource(source, n))).join('\n')
    const context = vm.createContext({ URL })
    vm.runInContext(code, context)
    return context as unknown as {
      isTrustedUserClick: (e: { isTrusted?: boolean }) => boolean
      isBareOriginUrl: (u: string) => boolean
      isVideoPageUrl: (u: string) => boolean
      videoPageUrlRank: (u: string) => 0 | 1 | null
      resolveVideoPageUrl: (c: unknown) => string | null
    }
  }

  function loadBackgroundResolution(): {
    isBareOrigin: (u: string) => boolean
    pickSniffedMediaUrl: (r: unknown) => string | null
  } {
    const here = dirname(fileURLToPath(import.meta.url))
    const source = readFileSync(resolve(here, '../extension/src/background.ts'), 'utf8')
    const code = ['isSupportedUrl', 'isBareOrigin', 'pickSniffedMediaUrl']
      .map((n) => stripTypeScriptTypes(extractFunctionSource(source, n)))
      .join('\n')
    const context = vm.createContext({ URL })
    vm.runInContext(code, context)
    return context as unknown as {
      isBareOrigin: (u: string) => boolean
      pickSniffedMediaUrl: (r: unknown) => string | null
    }
  }

  it('content.ts resolution copies match lib.ts', () => {
    const c = loadContentHelpers()
    // The synthetic-click guard copy must behave exactly like lib.ts.
    for (const e of [{ isTrusted: true }, { isTrusted: false }, {}]) {
      assert.equal(c.isTrustedUserClick(e), isTrustedUserClick(e), JSON.stringify(e))
    }
    const urls = [
      'https://www.facebook.com/',
      'https://www.facebook.com/reel/1',
      'https://www.facebook.com/watch?v=2',
      'https://www.facebook.com/Page/posts/pfbidX',
      'https://www.facebook.com/Page/videos/222',
      'https://www.facebook.com/story.php?story_fbid=3&id=4',
      'https://www.facebook.com/groups/9/permalink/8/',
      'https://www.facebook.com/share/p/zz/',
      'https://www.instagram.com/reel/Cx/',
      'https://www.youtube.com/shorts/abc',
      'https://www.tiktok.com/@u/video/123',
      'https://x.com/u/status/123',
      'https://example.com/page',
      'https://example.com/'
    ]
    for (const u of urls) {
      assert.equal(c.isBareOriginUrl(u), isBareOriginUrl(u), u)
      assert.equal(c.isVideoPageUrl(u), isVideoPageUrl(u), u)
      assert.equal(c.videoPageUrlRank(u), videoPageUrlRank(u), u)
    }
    const cases: unknown[] = [
      { pageUrl: 'https://www.facebook.com/', anchorHrefs: ['https://www.facebook.com/reel/9'] },
      { pageUrl: 'https://www.facebook.com/' },
      { pageUrl: 'https://example.com/story' },
      { pageUrl: 'https://www.facebook.com/', dataVideoId: '123' },
      {
        pageUrl: 'https://www.facebook.com/',
        postAnchorHrefs: ['https://www.facebook.com/PageA/posts/pfbidA'],
        anchorHrefs: ['https://www.facebook.com/PageB/videos/222']
      },
      {
        pageUrl: 'https://www.facebook.com/',
        postAnchorHrefs: [
          'https://www.facebook.com/PageB/posts/pfbidB',
          'https://www.facebook.com/PageB/videos/222'
        ]
      }
    ]
    for (const input of cases) {
      assert.equal(
        c.resolveVideoPageUrl(input),
        resolveVideoPageUrl(input as never),
        JSON.stringify(input)
      )
    }
  })

  it('background.ts sniff/bare-origin copies match lib.ts', () => {
    const b = loadBackgroundResolution()
    assert.equal(b.isBareOrigin('https://www.facebook.com/'), true)
    assert.equal(b.isBareOrigin('https://www.facebook.com/reel/1'), false)
    const res = [
      { url: 'https://cdn.example.com/movie.mp4', kind: 'video', lastSeenAt: 5 },
      { url: 'https://cdn.example.com/manifest.mpd', kind: 'dash', lastSeenAt: 1 }
    ]
    assert.equal(b.pickSniffedMediaUrl(res), pickSniffedMediaUrl(res))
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
