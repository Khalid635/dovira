import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import {
  MAX_SNIFFED_PER_TAB,
  addSniffed,
  badgeCount,
  classifyResource,
  extractResolution,
  groupResources,
  type SniffedResource
} from '../extension/src/lib.ts'

function res(
  url: string,
  kind: SniffedResource['kind'],
  over: Partial<SniffedResource> = {}
): SniffedResource {
  return {
    url,
    kind,
    contentType: null,
    size: null,
    firstSeenAt: 1000,
    lastSeenAt: 1000,
    ...over
  }
}

describe('sniffing classification (v1.7)', () => {
  it('classifies by extension', () => {
    assert.equal(classifyResource('https://cdn.example.com/v/movie.mp4', null, 5000), 'video')
    assert.equal(classifyResource('https://cdn.example.com/a/song.mp3', null, 5000), 'audio')
    assert.equal(classifyResource('https://cdn.example.com/s/master.m3u8', null, 5000), 'hls')
    // Manifests are tiny by nature — a 120-byte .m3u8 still counts.
    assert.equal(classifyResource('https://cdn.example.com/s/master.m3u8', null, 120), 'hls')
    assert.equal(classifyResource('https://cdn.example.com/s/manifest.mpd', null, 300), 'dash')
    assert.equal(classifyResource('https://cdn.example.com/t/en.vtt', null, 90), 'subtitle')
    assert.equal(classifyResource('https://cdn.example.com/s/manifest.mpd', null, 5000), 'dash')
    assert.equal(classifyResource('https://cdn.example.com/i/photo.jpg', null, 5000), 'image')
    assert.equal(classifyResource('https://cdn.example.com/t/en.vtt', null, 5000), 'subtitle')
    assert.equal(classifyResource('https://cdn.example.com/s/seg1.ts', null, 5000), 'segment')
    assert.equal(classifyResource('https://cdn.example.com/s/chunk-42.m4s', null, 5000), 'segment')
  })

  it('classifies by content-type when the URL has no extension', () => {
    assert.equal(
      classifyResource('https://cdn.example.com/stream/abc', 'video/mp4', 5000),
      'video'
    )
    assert.equal(
      classifyResource('https://cdn.example.com/stream/abc', 'application/vnd.apple.mpegurl', 5000),
      'hls'
    )
    assert.equal(
      classifyResource('https://cdn.example.com/stream/abc', 'application/dash+xml', 5000),
      'dash'
    )
    assert.equal(
      classifyResource('https://cdn.example.com/stream/abc', 'video/mp2t', 5000),
      'segment'
    )
    assert.equal(
      classifyResource('https://cdn.example.com/stream/abc', 'image/png', 5000),
      'image'
    )
  })

  it('segment-named media files are segments, not downloads', () => {
    assert.equal(
      classifyResource('https://cdn.example.com/v/segment-0007.mp4', 'video/mp4', 5000),
      'segment'
    )
  })

  it('rejects non-media, tiny noise, and non-http(s)', () => {
    assert.equal(classifyResource('https://example.com/page.html', 'text/html', 5000), null)
    assert.equal(classifyResource('https://example.com/app.js', 'text/javascript', 5000), null)
    assert.equal(classifyResource('https://example.com/pixel.gif', 'image/gif', 43), null)
    assert.equal(classifyResource('blob:https://example.com/abc', 'video/mp4', 5000), null)
    assert.equal(classifyResource('data:video/mp4;base64,AAAA', null, null), null)
    assert.equal(classifyResource('not a url', null, null), null)
  })

  it('query strings do not break extension detection', () => {
    assert.equal(
      classifyResource('https://cdn.example.com/v/movie.mp4?token=abc&x=1', null, 5000),
      'video'
    )
  })

  it('extractResolution reads dimensions and p-labels from the URL only', () => {
    assert.equal(extractResolution('https://cdn.example.com/v/1920x1080.mp4'), '1920×1080')
    assert.equal(extractResolution('https://cdn.example.com/v/movie_720p.mp4'), '720p')
    assert.equal(extractResolution('https://cdn.example.com/v/movie.mp4'), null)
  })
})

describe('sniffing grouping + dedupe (v1.7)', () => {
  it('HLS segments fold into their manifest; orphans are not listed', () => {
    const list = [
      res('https://cdn.example.com/hls/master.m3u8', 'hls'),
      res('https://cdn.example.com/hls/seg1.ts', 'segment'),
      res('https://cdn.example.com/hls/seg2.ts', 'segment'),
      res('https://other.example.com/x/orphan.ts', 'segment'),
      res('https://cdn.example.com/v/movie.mp4', 'video')
    ]
    const display = groupResources(list)
    assert.deepEqual(
      display.map((r) => r.url),
      ['https://cdn.example.com/hls/master.m3u8', 'https://cdn.example.com/v/movie.mp4']
    )
    assert.equal(display[0].segmentCount, 2)
  })

  it('DASH segments in a subfolder fold into the manifest above them', () => {
    const list = [
      res('https://cdn.example.com/dash/manifest.mpd', 'dash'),
      res('https://cdn.example.com/dash/720p/chunk-1.m4s', 'segment'),
      res('https://cdn.example.com/dash/720p/chunk-2.m4s', 'segment')
    ]
    const display = groupResources(list)
    assert.equal(display.length, 1)
    assert.equal(display[0].segmentCount, 2)
  })

  it('display order: manifests, video, audio, subtitles, images', () => {
    const list = [
      res('https://x.example.com/i.png', 'image', { firstSeenAt: 1 }),
      res('https://x.example.com/s.vtt', 'subtitle', { firstSeenAt: 2 }),
      res('https://x.example.com/a.mp3', 'audio', { firstSeenAt: 3 }),
      res('https://x.example.com/v.mp4', 'video', { firstSeenAt: 4 }),
      res('https://x.example.com/m.m3u8', 'hls', { firstSeenAt: 5 })
    ]
    assert.deepEqual(
      groupResources(list).map((r) => r.kind),
      ['hls', 'video', 'audio', 'subtitle', 'image']
    )
  })

  it('addSniffed dedupes by URL and fills a missing size', () => {
    const a = res('https://x.example.com/v.mp4', 'video', { firstSeenAt: 1, lastSeenAt: 1 })
    const b = res('https://x.example.com/v.mp4', 'video', {
      firstSeenAt: 5,
      lastSeenAt: 5,
      size: 9999
    })
    const out = addSniffed([a], b)
    assert.equal(out.length, 1)
    assert.equal(out[0].firstSeenAt, 1)
    assert.equal(out[0].lastSeenAt, 5)
    assert.equal(out[0].size, 9999)
  })

  it('addSniffed caps the list, evicting segments before manifests', () => {
    let list: SniffedResource[] = []
    list = addSniffed(list, res('https://x.example.com/m.m3u8', 'hls', { firstSeenAt: 0 }))
    for (let i = 0; i < MAX_SNIFFED_PER_TAB + 10; i++) {
      list = addSniffed(
        list,
        res(`https://x.example.com/seg${i}.ts`, 'segment', { firstSeenAt: i + 1 })
      )
    }
    assert.equal(list.length, MAX_SNIFFED_PER_TAB)
    assert.ok(list.some((r) => r.kind === 'hls'))
  })

  it('badgeCount counts media, not images or segments', () => {
    const list = [
      res('https://x.example.com/m.m3u8', 'hls'),
      res('https://x.example.com/seg.ts', 'segment'),
      res('https://x.example.com/i.png', 'image'),
      res('https://x.example.com/v.mp4', 'video')
    ]
    assert.equal(badgeCount(list), 2)
  })
})

describe('background sniffing copy stays in sync (v1.7)', () => {
  // Same drift-guard pattern as extension-lib.test.ts: extract the
  // service-worker copy of classifyResource and compare behavior.
  function loadBackgroundClassifier(): typeof classifyResource {
    const here = dirname(fileURLToPath(import.meta.url))
    const source = readFileSync(resolve(here, '../extension/src/background.ts'), 'utf8')
    const start = source.indexOf('function classifyResource(')
    assert.ok(start >= 0, 'classifyResource exists in background.ts')
    // The function ends at the next top-level function after it.
    const end = source.indexOf('\nfunction sniffSessionKey', start)
    assert.ok(end > start)
    const fnSrc = stripTypeScriptTypes(source.slice(start, end))
    const sets = stripTypeScriptTypes(
      source.slice(
        source.indexOf('const SNIFF_VIDEO'),
        source.indexOf('function classifyResource(')
      )
    )
    const context = vm.createContext({ URL })
    vm.runInContext(`${sets}\n${fnSrc}`, context)
    return context.classifyResource as typeof classifyResource
  }

  it('background classifyResource agrees with lib.ts on the case table', () => {
    const bg = loadBackgroundClassifier()
    const cases: Array<[string, string | null, number | null]> = [
      ['https://cdn.example.com/v/movie.mp4', null, 5000],
      ['https://cdn.example.com/a/song.mp3', null, 5000],
      ['https://cdn.example.com/s/master.m3u8', null, 5000],
      ['https://cdn.example.com/s/master.m3u8', null, 120],
      ['https://cdn.example.com/s/manifest.mpd', null, 5000],
      ['https://cdn.example.com/i/photo.jpg', null, 5000],
      ['https://cdn.example.com/t/en.vtt', null, 5000],
      ['https://cdn.example.com/s/seg1.ts', null, 5000],
      ['https://cdn.example.com/stream/abc', 'video/mp4', 5000],
      ['https://cdn.example.com/stream/abc', 'application/dash+xml', 5000],
      ['https://cdn.example.com/stream/abc', 'video/mp2t', 5000],
      ['https://cdn.example.com/v/segment-0007.mp4', 'video/mp4', 5000],
      ['https://example.com/page.html', 'text/html', 5000],
      ['https://example.com/pixel.gif', 'image/gif', 43],
      ['blob:https://example.com/abc', 'video/mp4', 5000]
    ]
    for (const [url, ct, size] of cases) {
      assert.equal(bg(url, ct, size), classifyResource(url, ct, size), url)
    }
  })
})
