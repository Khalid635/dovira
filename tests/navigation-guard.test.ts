import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { isAllowedAppNavigation, isSafeExternalUrl } from '../src/main/util/navigationGuard.ts'

describe('isSafeExternalUrl (openExternal allowlist)', () => {
  it('allows http and https', () => {
    assert.equal(isSafeExternalUrl('https://github.com/Khalid635/dovira'), true)
    assert.equal(isSafeExternalUrl('http://example.com/page?x=1'), true)
  })

  it('refuses local files, custom schemes and script URLs', () => {
    assert.equal(isSafeExternalUrl('file:///C:/Windows/System32/calc.exe'), false)
    assert.equal(isSafeExternalUrl('javascript:alert(1)'), false)
    assert.equal(isSafeExternalUrl('data:text/html,<script>1</script>'), false)
    assert.equal(isSafeExternalUrl('ms-msdt:/id PCWDiagnostic'), false)
    assert.equal(isSafeExternalUrl('chrome-extension://abc/options.html'), false)
    assert.equal(isSafeExternalUrl('mailto:someone@example.com'), false)
  })

  it('refuses malformed input', () => {
    assert.equal(isSafeExternalUrl(''), false)
    assert.equal(isSafeExternalUrl('not a url'), false)
    assert.equal(isSafeExternalUrl('https://'), false)
  })
})

describe('isAllowedAppNavigation (window pinning)', () => {
  const entry = 'file:///C:/app/resources/app.asar/out/renderer/index.html'

  it('allows the app entry page itself', () => {
    assert.equal(isAllowedAppNavigation(entry, entry), true)
  })

  it('allows the entry page with a query (progress windows)', () => {
    assert.equal(isAllowedAppNavigation(`${entry}?progress=abc-123`, entry), true)
  })

  it('refuses other local files', () => {
    assert.equal(
      isAllowedAppNavigation('file:///C:/app/resources/app.asar/out/renderer/other.html', entry),
      false
    )
    assert.equal(isAllowedAppNavigation('file:///C:/Users/x/secret.txt', entry), false)
  })

  it('refuses web navigation away from the app', () => {
    assert.equal(isAllowedAppNavigation('https://example.com/', entry), false)
    assert.equal(isAllowedAppNavigation('https://github.com/Khalid635/dovira', entry), false)
  })

  it('pins to the dev-server origin in development', () => {
    const devEntry = 'http://localhost:5173/'
    assert.equal(isAllowedAppNavigation('http://localhost:5173/', devEntry), true)
    assert.equal(isAllowedAppNavigation('http://localhost:5173/?progress=1', devEntry), true)
    assert.equal(isAllowedAppNavigation('http://localhost:9999/', devEntry), false)
    assert.equal(isAllowedAppNavigation('https://example.com/', devEntry), false)
  })

  it('refuses malformed input', () => {
    assert.equal(isAllowedAppNavigation('', entry), false)
    assert.equal(isAllowedAppNavigation(entry, ''), false)
  })
})
