import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const en = JSON.parse(
  readFileSync(join(here, '../src/renderer/src/i18n/en.json'), 'utf-8')
) as Record<string, string>
const bn = JSON.parse(
  readFileSync(join(here, '../src/renderer/src/i18n/bn.json'), 'utf-8')
) as Record<string, string>

describe('i18n key sets (en + bn must match exactly)', () => {
  it('has identical key sets', () => {
    assert.deepEqual(Object.keys(bn).sort(), Object.keys(en).sort())
  })

  it('has the Cobalt-features keys in both languages', () => {
    const keys = [
      'quickPaste.pasteDownload',
      'quickPaste.invalid',
      'quickPaste.noClipboard',
      'dialog.mediaItems',
      'dialog.mediaItemsHint',
      'settings.namePreset',
      'settings.namePresetHint',
      'settings.namePresetTitle',
      'settings.namePresetTitleQuality',
      'settings.namePresetTitleUploader',
      'settings.namePresetUploaderTitleQuality',
      'settings.namePresetTitleDate',
      'settings.namePresetCustom',
      'extension.apiDocs',
      'extension.apiDocsHint'
    ]
    for (const key of keys) {
      assert.ok(key in en, `missing en key ${key}`)
      assert.ok(key in bn, `missing bn key ${key}`)
      assert.ok(en[key].length > 0 && bn[key].length > 0)
    }
  })

  it('keeps the {n} placeholder in the media-items hint in both languages', () => {
    assert.ok(en['dialog.mediaItemsHint'].includes('{n}'))
    assert.ok(bn['dialog.mediaItemsHint'].includes('{n}'))
  })
})

describe('bn values are translated (issue #9)', () => {
  // bn values still identical to their en value. The five keys named in #9
  // are translated by the same PR; the rest are technical terms or pending
  // maintainer wording review — extend the fixed set or trim this list as
  // wording lands, so new untranslated strings keep failing here.
  const identicalAllowlist = new Set([
    'assistant.greeting',
    'assistant.emptyHint',
    'history.clear',
    'history.clearConfirm',
    'torrent.priorityHigh',
    'torrent.priorityNormal',
    'drawer.peers',
    'drawer.leechers',
    'drawer.ratio',
    'drawer.dht',
    'card.local',
    'card.publisherVerified',
    'card.budgetPaused',
    'stats.budget',
    'drawer.route',
    'drawer.publisherSha',
    'dialog.ruleTitle',
    'rule.reason.keyword',
    'settings.navAutomation',
    'settings.copy',
    'settings.copied',
    'settings.automation',
    'settings.geminiKey',
    'settings.rpc',
    'settings.rpcToken',
    'settings.webhook',
    'settings.webhookUrl',
    'settings.navLan',
    'settings.lanPaired',
    'settings.lanOnline',
    'settings.lanOffline',
    'settings.lanManualTag',
    'settings.lanRevoke',
    'lan.pairReject',
    'card.lan',
    'drawer.lanShareLink',
    'settings.studyAnki',
    'study.exportAnki',
    // Technical tokens, placeholders, presets and brand strings that are the
    // same in both languages by design (issue #9).
    'app.tagline',
    'assistant.findOne',
    'assistant.statusActive',
    'card.recording',
    'card.url',
    'diag.checkAria2',
    'diag.checkYtdlp',
    'dialog.batchPlaceholder',
    'grabber.urlPlaceholder',
    'settings.aria2Version',
    'settings.denoVersion',
    'settings.ffmpegVersion',
    'settings.speedLimitPreset100',
    'settings.speedLimitPreset1m',
    'settings.speedLimitPreset500',
    'settings.speedLimitPreset5m',
    'settings.version',
    'settings.ytDlpVersion',
    'settings.lan',
    'settings.lanSpeedCap',
    'settings.studyProviderOllama'
  ])

  it('has no bn value that is still the plain en word (outside the allowlist)', () => {
    const untranslated: string[] = []
    for (const [key, enValue] of Object.entries(en)) {
      if (bn[key] === enValue && !identicalAllowlist.has(key)) {
        untranslated.push(`${key}: "${enValue}"`)
      }
    }
    assert.deepEqual(untranslated, [])
  })

  it('keeps the five keys named in #9 translated', () => {
    for (const key of ['history.title', 'sidebar.history', 'settings.scheduler', 'settings.navScheduler', 'settings.proxyUrl']) {
      assert.notEqual(bn[key], en[key], `bn value for ${key} regressed to the en value`)
    }
  })
})
