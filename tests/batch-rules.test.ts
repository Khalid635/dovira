import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  applyBatchRule,
  emptyRule,
  judgeItem,
  mergeModelRule,
  normalizeDigits,
  parseBatchRule,
  ruleIsEmpty,
  type RuleItem
} from '../src/main/smart/batchRules.ts'

describe('normalizeDigits', () => {
  it('converts Bangla digits to ASCII', () => {
    assert.equal(normalizeDigits('৭২০পি ২ জিবি'), '720পি 2 জিবি')
    assert.equal(normalizeDigits('720p'), '720p')
  })
})

describe('parseBatchRule (English)', () => {
  it('parses the canonical example', () => {
    const r = parseBatchRule('only 720p, under 2 GB, Bangla subtitles if available')
    assert.equal(r.exactHeight, 720)
    assert.equal(r.maxBytes, 2_000_000_000)
    assert.equal(r.subtitleLang, 'bn')
    assert.equal(r.requireSubtitles, false)
    assert.deepEqual(r.unparsed, [])
  })

  it('max height vs exact height', () => {
    assert.equal(parseBatchRule('max 1080p').maxHeight, 1080)
    assert.equal(parseBatchRule('up to 720p').maxHeight, 720)
    assert.equal(parseBatchRule('720p').exactHeight, 720)
    assert.equal(parseBatchRule('at least 720p').minHeight, 720)
    assert.equal(parseBatchRule('4k').exactHeight, 2160)
  })

  it('sizes, durations, counts, formats', () => {
    const r = parseBatchRule('under 500 MB, first 5, mp4 only')
    assert.equal(r.maxBytes, 500_000_000)
    assert.equal(r.maxCount, 5)
    assert.deepEqual(r.formats, ['mp4'])
    assert.equal(parseBatchRule('at least 1 GB').minBytes, 1_000_000_000)
    assert.equal(parseBatchRule('under 10 minutes').maxDurationSec, 600)
    assert.equal(parseBatchRule('no mkv').excludeFormats.includes('mkv'), true)
  })

  it('required subtitles', () => {
    const r = parseBatchRule('English subtitles required')
    assert.equal(r.subtitleLang, 'en')
    assert.equal(r.requireSubtitles, true)
  })

  it('audio-only via mp3', () => {
    const r = parseBatchRule('mp3 only')
    assert.equal(r.audioOnly, true)
    assert.deepEqual(r.formats, ['mp3'])
  })

  it('quoted keywords include and exclude', () => {
    assert.deepEqual(parseBatchRule('"gradient descent"').includeKeywords, ['gradient descent'])
    assert.deepEqual(parseBatchRule('skip "live"').excludeKeywords, ['live'])
  })

  it('unparsed fragments are surfaced, never dropped', () => {
    const r = parseBatchRule('720p, the good ones please')
    assert.equal(r.exactHeight, 720)
    assert.deepEqual(r.unparsed, ['the good ones please'])
  })

  it('empty text yields an empty rule', () => {
    assert.equal(ruleIsEmpty(parseBatchRule('')), true)
    assert.equal(ruleIsEmpty(emptyRule()), true)
  })
})

describe('parseBatchRule (Bangla)', () => {
  it('parses the Bangla canonical example', () => {
    const r = parseBatchRule('শুধু ৭২০পি, ২ জিবি-এর বেশি না, বাংলা সাবটাইটেল থাকলে')
    assert.equal(r.exactHeight, 720)
    assert.equal(r.maxBytes, 2_000_000_000)
    assert.equal(r.subtitleLang, 'bn')
    assert.equal(r.requireSubtitles, false)
    // Regression: the 720 of "৭২০পি" must not double as a count.
    assert.equal(r.maxCount, null)
  })

  it('height numbers never double as counts (EN + BN)', () => {
    assert.equal(parseBatchRule('only 720p').maxCount, null)
    assert.equal(parseBatchRule('শুধু ১০৮০পি').maxCount, null)
    assert.equal(parseBatchRule('only 5 videos, 720p').maxCount, 5)
    assert.equal(parseBatchRule('শুধু ৫টা, ৭২০পি').maxCount, 5)
  })

  it('Bangla count and duration', () => {
    assert.equal(parseBatchRule('শুধু ৫টা').maxCount, 5)
    assert.equal(parseBatchRule('১০ মিনিটের কম').maxDurationSec, 600)
  })

  it('mixed Bangla + English', () => {
    const r = parseBatchRule('max 1080p, ১ জিবি-এর বেশি না')
    assert.equal(r.maxHeight, 1080)
    assert.equal(r.maxBytes, 1_000_000_000)
  })
})

describe('judgeItem', () => {
  const item = (over: Partial<RuleItem> = {}): RuleItem => ({
    id: 'x',
    title: 'Lecture 3 — Gradient Descent',
    heights: [360, 720, 1080],
    sizeBytes: 800_000_000,
    ext: 'mp4',
    kind: 'video',
    subtitleLangs: ['en', 'bn'],
    durationSec: 1200,
    ...over
  })

  it('matches a conforming item', () => {
    const r = parseBatchRule('only 720p, under 2 GB, Bangla subtitles if available')
    assert.deepEqual(judgeItem(r, item()), { match: true, reasons: [] })
  })

  it('excludes with reasons', () => {
    const r = parseBatchRule('only 720p, under 500 MB')
    const v = judgeItem(r, item({ heights: [1080], sizeBytes: 900_000_000 }))
    assert.equal(v.match, false)
    assert.ok(v.reasons.includes('rule.reason.height'))
    assert.ok(v.reasons.includes('rule.reason.size'))
  })

  it('unknown facts pass (playlist entries)', () => {
    const r = parseBatchRule('only 720p, under 2 GB, Bangla subtitles required')
    const v = judgeItem(r, { id: 'p', title: 'Some video', durationSec: 300 })
    assert.equal(v.match, true)
  })

  it('required subtitles exclude when known-missing', () => {
    const r = parseBatchRule('Bangla subtitles required')
    assert.equal(judgeItem(r, item({ subtitleLangs: ['en'], autoCaptionLangs: [] })).match, false)
    assert.equal(judgeItem(r, item({ subtitleLangs: [], autoCaptionLangs: ['bn'] })).match, true)
  })

  it('keywords judge the title', () => {
    const r = parseBatchRule('"gradient descent"')
    assert.equal(judgeItem(r, item()).match, true)
    assert.equal(judgeItem(r, item({ title: 'Cooking show' })).match, false)
  })
})

describe('applyBatchRule', () => {
  it('maxCount trims later matches with the count reason', () => {
    const r = parseBatchRule('first 2')
    const items: RuleItem[] = [1, 2, 3].map((n) => ({ id: `i${n}`, title: `v${n}` }))
    const v = applyBatchRule(r, items)
    assert.deepEqual(v.map((x) => x.match), [true, true, false])
    assert.ok(v[2].reasons.includes('rule.reason.count'))
  })
})

describe('mergeModelRule', () => {
  it('fills only empty fields and validates ranges', () => {
    const local = parseBatchRule('720p, the good ones')
    const merged = mergeModelRule(local, {
      exactHeight: 1080,
      maxBytes: 3_000_000_000,
      formats: ['mp4', 'exe-malware'],
      maxCount: 999_999,
      subtitleLang: 'BN'
    })
    assert.equal(merged.exactHeight, 720) // local wins
    assert.equal(merged.maxBytes, 3_000_000_000)
    assert.deepEqual(merged.formats, ['mp4'])
    assert.equal(merged.maxCount, null) // out of range rejected
    assert.equal(merged.subtitleLang, 'bn')
    assert.deepEqual(merged.unparsed, []) // model added something
  })

  it('non-object model output is a no-op', () => {
    const local = parseBatchRule('720p')
    assert.deepEqual(mergeModelRule(local, null), local)
    assert.deepEqual(mergeModelRule(local, 'junk'), local)
  })

  it('model that adds nothing keeps unparsed fragments', () => {
    const local = parseBatchRule('the good ones')
    const merged = mergeModelRule(local, {})
    assert.deepEqual(merged.unparsed, ['the good ones'])
  })
})
