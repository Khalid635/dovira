import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  unwrapWrappedUrl,
  isShortenerUrl,
  resolveShortUrl,
  unwrapUrl
} from '../src/main/util/unwrap.ts'

const unwrapWrappedUrl2 = (u: string): string => unwrapWrappedUrl(u).url

const b64 = (s: string): string => Buffer.from(s, 'utf-8').toString('base64')

describe('wrapped-link unwrap (v1.6)', () => {
  it('unwraps parameter wrappers', () => {
    assert.equal(
      unwrapWrappedUrl2('https://www.google.com/url?q=https%3A%2F%2Fexample.com%2Ff.zip&sa=D'),
      'https://example.com/f.zip'
    )
    assert.equal(
      unwrapWrappedUrl2('https://l.facebook.com/l.php?u=https%3A%2F%2Fexample.com%2Fv.mp4&h=AT0'),
      'https://example.com/v.mp4'
    )
    assert.equal(
      unwrapWrappedUrl2('https://www.youtube.com/redirect?q=https%3A%2F%2Fexample.com%2Fx'),
      'https://example.com/x'
    )
    assert.equal(
      unwrapWrappedUrl2('https://duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa'),
      'https://example.com/a'
    )
    assert.equal(
      unwrapWrappedUrl2('https://href.li/?https://example.com/b'),
      'https://example.com/b'
    )
  })

  it('never unwraps a normal watch/page URL', () => {
    const watch = 'https://www.youtube.com/watch?v=abc123'
    assert.equal(unwrapWrappedUrl2(watch), watch)
    const plain = 'https://example.com/file.zip'
    assert.equal(unwrapWrappedUrl2(plain), plain)
  })

  it('unwraps nested wrappers up to 3 levels', () => {
    const inner = 'https://example.com/deep.zip'
    const once = `https://www.google.com/url?q=${encodeURIComponent(inner)}`
    const twice = `https://l.facebook.com/l.php?u=${encodeURIComponent(once)}`
    assert.equal(unwrapWrappedUrl2(twice), inner)
  })

  it('decodes thunder/flashget/qqdl base64 schemes', () => {
    const target = 'https://example.com/movie.mp4'
    assert.equal(unwrapWrappedUrl2(`thunder://${b64(`AA${target}ZZ`)}`), target)
    assert.equal(unwrapWrappedUrl2(`flashget://${b64(`[FLASHGET]${target}[FLASHGET]`)}`), target)
    assert.equal(unwrapWrappedUrl2(`qqdl://${b64(target)}`), target)
  })

  it('leaves undecodable schemes alone', () => {
    assert.equal(unwrapWrappedUrl2('thunder://!!!not-base64!!!'), 'thunder://!!!not-base64!!!')
  })

  it('recognizes shortener hosts only', () => {
    assert.equal(isShortenerUrl('https://t.co/abc'), true)
    assert.equal(isShortenerUrl('https://bit.ly/xyz'), true)
    assert.equal(isShortenerUrl('https://example.com/abc'), false)
    assert.equal(isShortenerUrl('magnet:?xt=urn:btih:abc'), false)
  })

  it('resolves shorteners via HEAD redirects (fake fetch)', async () => {
    const fakeFetch = (async (url: string) => {
      if (url === 'https://t.co/abc') {
        return {
          status: 302,
          headers: {
            get: (n: string) => (n === 'location' ? 'https://example.com/real.zip' : null)
          }
        }
      }
      return { status: 200, headers: { get: () => null } }
    }) as never
    assert.equal(
      await resolveShortUrl('https://t.co/abc', fakeFetch),
      'https://example.com/real.zip'
    )
  })

  it('unwrapUrl: pure first, shortener second, passthrough otherwise', async () => {
    const fakeFetch = (async (url: string) => {
      if (url === 'https://bit.ly/x') {
        return {
          status: 301,
          headers: {
            get: (n: string) =>
              n === 'location'
                ? 'https://www.google.com/url?q=https%3A%2F%2Fexample.com%2Ffinal.zip'
                : null
          }
        }
      }
      return { status: 200, headers: { get: () => null } }
    }) as never
    const r = await unwrapUrl('https://bit.ly/x', fakeFetch)
    assert.equal(r.url, 'https://example.com/final.zip')
    assert.equal(r.unwrapped, true)

    const plain = await unwrapUrl('https://example.com/f.zip', fakeFetch)
    assert.equal(plain.url, 'https://example.com/f.zip')
    assert.equal(plain.unwrapped, false)
  })

  it('unwrapUrl never throws on fetch failure', async () => {
    const failing = (async () => {
      throw new Error('offline')
    }) as never
    const r = await unwrapUrl('https://t.co/abc', failing)
    assert.equal(r.url, 'https://t.co/abc')
    assert.equal(r.unwrapped, false)
  })
})
