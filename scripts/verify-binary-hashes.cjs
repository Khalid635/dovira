/**
 * Build-time integrity gate: verifies the engine binaries that are about
 * to ship (or just shipped) against src/main/binary-hashes.json — the same
 * manifest the app checks at startup (src/main/security.ts). A mismatch
 * here means the packaged app would greet the user with an "Engine binary
 * warning", so the build must fail instead.
 *
 * Used by:
 *  - scripts/after-pack-verify.cjs (electron-builder afterPack hook —
 *    runs on every dist build, local and CI, against the packed payload)
 *  - CLI: node scripts/verify-binary-hashes.cjs [--platform win|mac|linux]
 *         [--bin-dir <dir>]   (defaults: host platform, resources/bin/<p>)
 *
 * Rules: an engine listed in the manifest must exist and hash-match
 * (mismatch/missing = failure). An engine present in the payload but not
 * in the manifest (e.g. source-built macOS aria2) is reported as
 * "unlisted" and does not fail — the runtime check treats it as unknown.
 */
const { createHash } = require('node:crypto')
const { createReadStream, existsSync, readFileSync } = require('node:fs')
const { join } = require('node:path')

const ENGINE_FILES = {
  win: { aria2: 'aria2c.exe', 'yt-dlp': 'yt-dlp.exe', ffmpeg: 'ffmpeg.exe', deno: 'deno.exe' },
  mac: { aria2: 'aria2c', 'yt-dlp': 'yt-dlp_macos', ffmpeg: 'ffmpeg', deno: 'deno' },
  linux: { aria2: 'aria2c', 'yt-dlp': 'yt-dlp_linux', ffmpeg: 'ffmpeg', deno: 'deno' }
}

function sha256File(path) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(path)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('end', () => resolve(hash.digest('hex')))
    stream.on('error', reject)
  })
}

/**
 * Pure comparison: given manifest hashes for a platform and a map of
 * engine -> actual hash (null = file missing), return per-engine results.
 */
function compareHashes(expected, actuals) {
  const results = []
  for (const [name, expectedHash] of Object.entries(expected)) {
    const actual = actuals[name]
    if (actual === null || actual === undefined) {
      results.push({ name, status: 'missing', expected: expectedHash })
    } else if (actual.toLowerCase() === String(expectedHash).toLowerCase()) {
      results.push({ name, status: 'ok', expected: expectedHash, actual })
    } else {
      results.push({ name, status: 'mismatch', expected: expectedHash, actual })
    }
  }
  for (const name of Object.keys(actuals)) {
    if (!(name in expected) && actuals[name]) {
      results.push({ name, status: 'unlisted', actual: actuals[name] })
    }
  }
  return results
}

async function verifyPayload({ manifest, platform, binDir }) {
  const expected = manifest[platform] ?? {}
  const files = ENGINE_FILES[platform]
  if (!files) throw new Error(`Unknown platform: ${platform}`)
  const actuals = {}
  for (const [name, file] of Object.entries(files)) {
    const full = join(binDir, file)
    actuals[name] = existsSync(full) ? await sha256File(full) : null
  }
  const results = compareHashes(expected, actuals)
  const failures = results.filter((r) => r.status === 'mismatch' || r.status === 'missing')
  return { results, failures, ok: failures.length === 0 }
}

function formatResults(results) {
  return results
    .map((r) => {
      if (r.status === 'ok') return `  ok        ${r.name}`
      if (r.status === 'unlisted') return `  unlisted  ${r.name} (no manifest hash - runtime reports unknown)`
      if (r.status === 'missing') return `  MISSING   ${r.name} (manifest expects ${r.expected})`
      return `  MISMATCH  ${r.name} (expected ${r.expected}, actual ${r.actual})`
    })
    .join('\n')
}

async function main() {
  const root = join(__dirname, '..')
  const args = process.argv.slice(2)
  const argVal = (flag) => {
    const i = args.indexOf(flag)
    return i >= 0 ? args[i + 1] : undefined
  }
  const platform =
    argVal('--platform') ??
    (process.platform === 'darwin' ? 'mac' : process.platform === 'linux' ? 'linux' : 'win')
  const binDir = argVal('--bin-dir') ?? join(root, 'resources', 'bin', platform)
  const manifest = JSON.parse(readFileSync(join(root, 'src', 'main', 'binary-hashes.json'), 'utf-8'))
  console.log(`Verifying ${platform} engine binaries in ${binDir} against binary-hashes.json`)
  const { results, ok } = await verifyPayload({ manifest, platform, binDir })
  console.log(formatResults(results))
  if (!ok) {
    console.error(
      'Engine binary hash verification FAILED - the packaged app would warn about tampered engines.\n' +
        'Fix: npm run fetch-binaries && npm run generate-hashes, then rebuild.'
    )
    process.exit(1)
  }
  console.log('Engine binary hashes verified.')
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err.message)
    process.exit(1)
  })
}

module.exports = { ENGINE_FILES, compareHashes, verifyPayload, formatResults, sha256File }
