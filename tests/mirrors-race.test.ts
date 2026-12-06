import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  isMirrorEligible,
  buildMirrorCandidates,
  isValidMirrorTemplate,
  raceMirrors,
  stripAuthHeaders,
  type MirrorProbeResult
} from '../src/main/smart/mirrors.ts'

const GH = 'https://github.com/Khalid635/dovira/releases/download/v1.5.0/DOVIRA-Setup.exe'
const HF = 'https://huggingface.co/user/model/resolve/main/model.bin'

describe('mirror race (v1.6)', () => {
  it('eligibility: GitHub releases + HF resolve only', () => {
    assert.equal(isMirrorEligible(GH), true)
    assert.equal(
      isMirrorEligible('https://github.com/Khalid635/dovira/archive/refs/tags/v1.zip'),
      true
    )
    assert.equal(isMirrorEligible('https://objects.githubusercontent.com/abc'), true)
    assert.equal(isMirrorEligible(HF), true)
    assert.equal(isMirrorEligible('https://cdn-lfs.huggingface.co/repos/x/file.bin'), true)
    assert.equal(isMirrorEligible('https://github.com/Khalid635/dovira'), false)
    assert.equal(isMirrorEligible('https://huggingface.co/user/model'), false)
    assert.equal(isMirrorEligible('https://example.com/f.zip'), false)
    assert.equal(isMirrorEligible('magnet:?xt=urn:btih:abc'), false)
  })

  it('candidates: original first, templates expanded, capped + deduped', () => {
    const c = buildMirrorCandidates(GH, [
      'https://mirror.example/{url}',
      'https://enc.example/?u={urlEncoded}',
      'https://mirror.example/{url}', // dupe
      'https://bad.example/no-placeholder', // invalid
      ''
    ])
    assert.equal(c[0], GH)
    assert.equal(c[1], `https://mirror.example/${GH}`)
    assert.equal(c[2], `https://enc.example/?u=${encodeURIComponent(GH)}`)
    assert.equal(c.length, 3)
    assert.deepEqual(buildMirrorCandidates(GH, []), [GH])
  })

  it('template validation', () => {
    assert.equal(isValidMirrorTemplate('https://m.example/{url}'), true)
    assert.equal(isValidMirrorTemplate('https://m.example/?u={urlEncoded}'), true)
    assert.equal(isValidMirrorTemplate('https://m.example/plain'), false)
    assert.equal(isValidMirrorTemplate('not a url {url}'), false)
  })

  it('race picks the fastest validated candidate; original stays as fallback', async () => {
    const probe = async (url: string): Promise<MirrorProbeResult> => {
      const base = { url, ok: true, status: 200, size: 1000, ranges: true }
      if (url.includes('fast.example')) return { ...base, ms: 50 }
      if (url.includes('slow.example')) return { ...base, ms: 900 }
      return { ...base, ms: 400 }
    }
    const r = await raceMirrors([GH, 'https://slow.example/x', 'https://fast.example/x'], probe)
    assert.equal(r.winner, 'https://fast.example/x')
    assert.equal(r.usedMirror, true)
    assert.ok(r.fallbacks.includes(GH))
    assert.ok(r.fallbacks.includes('https://slow.example/x'))
  })

  it('range support outranks raw speed', async () => {
    const probe = async (url: string): Promise<MirrorProbeResult> => {
      if (url.includes('noranges.example'))
        return { url, ok: true, status: 200, ms: 10, size: 1000, ranges: false }
      return { url, ok: true, status: 200, ms: 300, size: 1000, ranges: true }
    }
    const r = await raceMirrors([GH, 'https://noranges.example/x'], probe)
    assert.equal(r.winner, GH)
    // The no-range mirror stays as a fallback, so usedMirror is true
    // (aria2 may still fall back to it — headers must be stripped).
    assert.equal(r.usedMirror, true)
    assert.deepEqual(r.fallbacks, ['https://noranges.example/x'])
  })

  it('a zero-size or failed probe never wins; all-fail keeps the original', async () => {
    const probe = async (url: string): Promise<MirrorProbeResult> => {
      if (url.includes('zero.example'))
        return { url, ok: true, status: 200, ms: 5, size: 0, ranges: true }
      return { url, ok: false, status: null, ms: 5, size: null, ranges: false }
    }
    const r = await raceMirrors([GH, 'https://zero.example/x'], probe)
    assert.equal(r.winner, GH)
    assert.deepEqual(r.fallbacks, [])
  })

  it('single candidate = no-op (original-only default)', async () => {
    let probed = 0
    const probe = async (url: string): Promise<MirrorProbeResult> => {
      probed++
      return { url, ok: true, status: 200, ms: 1, size: 1, ranges: true }
    }
    const r = await raceMirrors([GH], probe)
    assert.equal(r.winner, GH)
    assert.equal(probed, 0)
  })

  it('strips credential headers for mirrors, keeps the rest', () => {
    const out = stripAuthHeaders([
      'User-Agent: Mozilla/5.0',
      'Cookie: session=secret',
      'Authorization: Bearer x',
      'Referer: https://example.com/'
    ])
    assert.deepEqual(out, ['User-Agent: Mozilla/5.0', 'Referer: https://example.com/'])
  })
})
