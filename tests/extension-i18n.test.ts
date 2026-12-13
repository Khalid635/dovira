// Extension popup/options localization (#13): the en/bn dictionaries must
// cover the same keys, the language choice must prefer the synced app
// language and fall back to the browser language, and the DOM marker pass
// must translate the static texts without touching anything else.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import ts from 'typescript'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

interface I18nModule {
  resolveLang: (stored: unknown, browserLang: string) => 'en' | 'bn'
  t: (lang: 'en' | 'bn', key: string, params?: Record<string, string | number>) => string
  applyDomI18n: (lang: 'en' | 'bn', root: Document) => void
}

function loadI18n(): I18nModule {
  const source = readFileSync(join(root, 'extension', 'src', 'i18n.ts'), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true
    },
    fileName: 'i18n.ts'
  })
  const module = { exports: {} as Record<string, unknown> }
  vm.runInNewContext(outputText, { module, exports: module.exports, console, require: () => ({}) })
  return module.exports as I18nModule
}

test('extension i18n: en and bn dictionaries cover the same keys', () => {
  const en = readFileSync(join(root, 'extension', 'src', 'i18n.ts'), 'utf8')
  const keys = [...en.matchAll(/'([a-z]+\.[a-zA-Z.]+)':/g)].map((m) => m[1])
  assert.ok(keys.length >= 40, `expected a real dictionary, found ${keys.length} keys`)
  const text = en
  for (const key of keys) {
    const occurrences = text.split(`'${key}'`).length - 1
    assert.equal(occurrences, 2, `key ${key} must exist in both the en and bn dictionaries`)
  }
})

test('extension i18n: synced language wins, then the browser language', () => {
  const { resolveLang } = loadI18n()
  assert.equal(resolveLang('bn', 'en-US'), 'bn')
  assert.equal(resolveLang('en', 'bn-BD'), 'en')
  assert.equal(resolveLang(undefined, 'bn-BD'), 'bn')
  assert.equal(resolveLang(undefined, 'bn'), 'bn')
  assert.equal(resolveLang(undefined, 'en-US'), 'en')
  assert.equal(resolveLang(undefined, 'ja-JP'), 'en')
  // A corrupted stored value falls back to the browser language too.
  assert.equal(resolveLang('fr', 'bn-BD'), 'bn')
})

test('extension i18n: t() interpolates params and falls back to en then the key', () => {
  const { t } = loadI18n()
  assert.equal(t('en', 'tab.resourcesCount', { n: 3 }), 'Resources (3)')
  assert.ok(t('bn', 'tab.resourcesCount', { n: 3 }).includes('3'))
  assert.equal(t('en', 'btn.sentFailed', { sent: 2, failed: 1 }), 'Sent 2, failed 1')
  assert.equal(t('en', 'key.only.in.en', undefined), 'key.only.in.en')
})

test('extension i18n: data-i18n markers in the HTML files exist in the dictionaries', () => {
  const { t } = loadI18n()
  const source = readFileSync(join(root, 'extension', 'src', 'i18n.ts'), 'utf8')
  const keys = new Set([...source.matchAll(/'([a-z]+\.[a-zA-Z.]+)':/g)].map((m) => m[1]))
  for (const file of ['popup.html', 'options.html']) {
    const html = readFileSync(join(root, 'extension', 'src', file), 'utf8')
    const used = [...html.matchAll(/data-i18n(?:-placeholder)?="([^"]+)"/g)].map((m) => m[1])
    assert.ok(used.length >= 5, `${file} should localize its static texts`)
    for (const key of used) {
      assert.ok(keys.has(key), `${file} uses unknown i18n key: ${key}`)
      assert.notEqual(t('en', key), key, `${file} key ${key} has no English text`)
      assert.notEqual(t('bn', key), key, `${file} key ${key} has no Bangla text`)
    }
  }
})

test('extension i18n: applyDomI18n fills markers and leaves other nodes alone', () => {
  const { applyDomI18n } = loadI18n()
  const datasetOf = (attrs: Record<string, string>): Record<string, string> => {
    const out: Record<string, string> = {}
    for (const [k, v] of Object.entries(attrs)) {
      if (k.startsWith('data-')) out[k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = v
    }
    return out
  }
  const el = (tag: string, attrs: Record<string, string>, text = ''): HTMLElement =>
    ({ dataset: datasetOf(attrs), textContent: text }) as unknown as HTMLElement
  const marked = el('div', { 'data-i18n': 'status.checking' }, 'Checking app…')
  const plain = el('div', {}, 'untouched')
  const input = el('input', {
    'data-i18n-placeholder': 'label.tokenPlaceholder'
  }) as HTMLInputElement
  ;(input as unknown as { placeholder: string }).placeholder = 'Paste the token from the app'
  const fakeRoot = {
    querySelectorAll: (sel: string) =>
      sel === '[data-i18n]' ? [marked] : sel === '[data-i18n-placeholder]' ? [input] : []
  } as unknown as Document
  applyDomI18n('bn', fakeRoot)
  assert.equal(marked.textContent, 'অ্যাপ যাচাই হচ্ছে…')
  assert.equal(plain.textContent, 'untouched')
  assert.equal(input.placeholder, 'অ্যাপ থেকে টোকেনটি বসাও')
})
