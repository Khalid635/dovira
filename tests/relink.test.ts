import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { assessRelink, probeRelinkTarget } from '../src/main/util/relink.ts'

describe('relink heuristics (v1.6)', () => {
  const base = {
    probedSize: 1000 as number | null,
    probedName: 'file.zip' as string | null,
    acceptRanges: true,
    currentSize: 1000 as number | null,
    currentName: 'file.zip',
    doneBytes: 400
  }

  it('exact size match resumes silently', () => {
    assert.equal(assessRelink(base).verdict, 'match')
  })

  it('different size is a mismatch (different file/encode)', () => {
    assert.equal(assessRelink({ ...base, probedSize: 2000 }).verdict, 'mismatch')
  })

  it('a partial without range support cannot resume', () => {
    assert.equal(assessRelink({ ...base, acceptRanges: false }).verdict, 'mismatch')
  })

  it('no partial yet: range support does not matter', () => {
    assert.equal(assessRelink({ ...base, acceptRanges: false, doneBytes: 0 }).verdict, 'match')
  })

  it('different extension is a mismatch even without sizes', () => {
    assert.equal(
      assessRelink({ ...base, probedSize: null, currentSize: null, probedName: 'file.rar' })
        .verdict,
      'mismatch'
    )
  })

  it('same name without sizes is unknown (resume, aria2 guards the rest)', () => {
    assert.equal(assessRelink({ ...base, probedSize: null, currentSize: null }).verdict, 'unknown')
  })

  it('probeRelinkTarget reads size/name/ranges from HEAD (fake fetch)', async () => {
    const fakeFetch = (async () => ({
      ok: true,
      status: 200,
      url: 'https://cdn.example/file.zip',
      headers: {
        get: (n: string) => {
          if (n === 'content-length') return '4096'
          if (n === 'accept-ranges') return 'bytes'
          if (n === 'content-disposition') return 'attachment; filename="file.zip"'
          return null
        }
      }
    })) as never
    const r = await probeRelinkTarget('https://example.com/file.zip', fakeFetch)
    assert.equal(r.ok, true)
    assert.equal(r.size, 4096)
    assert.equal(r.filename, 'file.zip')
    assert.equal(r.acceptRanges, true)
    assert.equal(r.finalUrl, 'https://cdn.example/file.zip')
  })

  it('probeRelinkTarget reports 404 as unreachable', async () => {
    const fakeFetch = (async () => ({
      ok: false,
      status: 404,
      url: 'https://example.com/gone.zip',
      headers: { get: () => null }
    })) as never
    const r = await probeRelinkTarget('https://example.com/gone.zip', fakeFetch)
    assert.equal(r.ok, false)
    assert.equal(r.status, 404)
  })

  it('probeRelinkTarget falls back to a ranged GET when HEAD is refused', async () => {
    const fakeFetch = (async (_url: string, init?: { method?: string }) => {
      if (init?.method === 'HEAD') {
        return {
          ok: false,
          status: 405,
          url: 'https://example.com/f.zip',
          headers: { get: () => null }
        }
      }
      return {
        ok: true,
        status: 206,
        url: 'https://example.com/f.zip',
        headers: {
          get: (n: string) => (n === 'content-range' ? 'bytes 0-0/777' : null)
        }
      }
    }) as never
    const r = await probeRelinkTarget('https://example.com/f.zip', fakeFetch)
    assert.equal(r.ok, true)
    assert.equal(r.size, 777)
    assert.equal(r.acceptRanges, true)
  })
})
