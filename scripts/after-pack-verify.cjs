/**
 * electron-builder afterPack hook: verify the packed engine binaries
 * against src/main/binary-hashes.json (the manifest bundled into the
 * asar and checked by the app at startup). Throws on mismatch/missing,
 * which fails the build — a shipped binary must never differ from the
 * shipped manifest. Runs on every dist build: local build:win/mac/linux
 * and every CI leg, with no workflow changes needed.
 */
const { existsSync, readFileSync, readdirSync } = require('node:fs')
const { join } = require('node:path')
const { verifyPayload, formatResults } = require('./verify-binary-hashes.cjs')

function payloadBinDir(context) {
  const platformName = context.electronPlatformName
  if (platformName === 'win32') {
    return {
      platform: 'win',
      binDir: join(context.appOutDir, 'resources', 'app.asar.unpacked', 'resources', 'bin', 'win')
    }
  }
  if (platformName === 'darwin') {
    const app = readdirSync(context.appOutDir).find((n) => n.endsWith('.app'))
    if (!app) throw new Error(`afterPack: no .app bundle in ${context.appOutDir}`)
    return {
      platform: 'mac',
      binDir: join(
        context.appOutDir,
        app,
        'Contents',
        'Resources',
        'app.asar.unpacked',
        'resources',
        'bin',
        'mac'
      )
    }
  }
  return {
    platform: 'linux',
    binDir: join(context.appOutDir, 'resources', 'app.asar.unpacked', 'resources', 'bin', 'linux')
  }
}

exports.default = async function afterPack(context) {
  const { platform, binDir } = payloadBinDir(context)
  if (!existsSync(binDir)) {
    throw new Error(`afterPack: engine bin dir not found in payload: ${binDir}`)
  }
  const manifestPath = join(context.packager.projectDir, 'src', 'main', 'binary-hashes.json')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf-8'))
  const { results, ok } = await verifyPayload({ manifest, platform, binDir })
  console.log(`[afterPack] engine binary hash check (${platform}):\n${formatResults(results)}`)
  if (!ok) {
    throw new Error(
      'Engine binary hash verification failed for the packed payload - refusing to ship.\n' +
        'The manifest (src/main/binary-hashes.json) does not match the packaged binaries.\n' +
        'Fix: npm run fetch-binaries && npm run generate-hashes, then rebuild.'
    )
  }
}
