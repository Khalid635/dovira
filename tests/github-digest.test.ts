import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  parseGithubReleaseUrl,
  parseReleaseAssets,
  publisherSha256,
  releaseApiUrl
} from '../src/main/util/githubDigest.ts'

const SHA = 'a'.repeat(64)

describe('parseGithubReleaseUrl', () => {
  it('parses a release-asset URL', () => {
    assert.deepEqual(
      parseGithubReleaseUrl(
        'https://github.com/Khalid635/dovira/releases/download/v1.7.0/DOVIRA-Setup.exe'
      ),
      { owner: 'Khalid635', repo: 'dovira', tag: 'v1.7.0', asset: 'DOVIRA-Setup.exe' }
    )
  })

  it('URL-decodes tag and asset', () => {
    const ref = parseGithubReleaseUrl(
      'https://github.com/o/r/releases/download/v1.0%20beta/my%20file.zip'
    )
    assert.equal(ref?.tag, 'v1.0 beta')
    assert.equal(ref?.asset, 'my file.zip')
  })

  it('rejects non-release URLs', () => {
    assert.equal(parseGithubReleaseUrl('https://github.com/o/r'), null)
    assert.equal(parseGithubReleaseUrl('https://github.com/o/r/releases/tag/v1'), null)
    assert.equal(parseGithubReleaseUrl('https://example.com/o/r/releases/download/v1/a.zip'), null)
    assert.equal(parseGithubReleaseUrl('not a url'), null)
    assert.equal(parseGithubReleaseUrl('https://api.github.com/repos/o/r/releases/assets/1'), null)
  })
})

describe('releaseApiUrl', () => {
  it('builds the release-by-tag API URL with encoding', () => {
    assert.equal(
      releaseApiUrl({ owner: 'o', repo: 'r', tag: 'v1.0 beta', asset: 'a.zip' }),
      'https://api.github.com/repos/o/r/releases/tags/v1.0%20beta'
    )
  })
})

describe('parseReleaseAssets + publisherSha256', () => {
  const payload = {
    assets: [
      { name: 'app.exe', digest: `sha256:${SHA}` },
      { name: 'notes.txt', digest: null },
      { name: 'bad.bin', digest: 'md5:abc' },
      { digest: `sha256:${SHA}` },
      'junk'
    ]
  }

  it('extracts named assets only', () => {
    const assets = parseReleaseAssets(payload)
    assert.deepEqual(
      assets.map((a) => a.name),
      ['app.exe', 'notes.txt', 'bad.bin']
    )
  })

  it('returns the lowercase sha256 for a matching asset', () => {
    const assets = parseReleaseAssets(payload)
    assert.equal(publisherSha256(assets, 'app.exe'), SHA)
  })

  it('null when no digest, wrong algorithm, or asset missing', () => {
    const assets = parseReleaseAssets(payload)
    assert.equal(publisherSha256(assets, 'notes.txt'), null)
    assert.equal(publisherSha256(assets, 'bad.bin'), null)
    assert.equal(publisherSha256(assets, 'missing.exe'), null)
  })

  it('garbage payloads yield no assets', () => {
    assert.deepEqual(parseReleaseAssets(null), [])
    assert.deepEqual(parseReleaseAssets({}), [])
    assert.deepEqual(parseReleaseAssets({ assets: 'nope' }), [])
  })
})
