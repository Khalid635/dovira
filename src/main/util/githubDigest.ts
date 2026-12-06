/**
 * v1.8 (Signature core) — publisher hash verification for GitHub
 * release assets.
 *
 * GitHub publishes a SHA-256 `digest` on release assets (REST API,
 * `GET /repos/{owner}/{repo}/releases/tags/{tag}` -> assets[].digest
 * as "sha256:..."). For a download whose URL is a release-asset URL,
 * DOVIRA fetches that digest and compares it with the downloaded
 * file's own SHA-256: match -> "Publisher-verified", mismatch ->
 * loud flag (the file is kept, never auto-deleted), no digest ->
 * honest "no publisher digest available".
 *
 * Pure URL/JSON helpers here; the network fetch + file hash live in
 * the queue (which owns side effects). Unauthenticated API use only
 * (60 req/h is plenty — digests are cached per URL).
 */

export interface GithubReleaseRef {
  owner: string
  repo: string
  tag: string
  asset: string
}

/**
 * Parse a GitHub release-asset download URL:
 *   https://github.com/{owner}/{repo}/releases/download/{tag}/{asset}
 * The tag and asset are URL-decoded. Returns null for anything else
 * (including the api.github.com asset URLs, which need a token).
 */
export function parseGithubReleaseUrl(url: string): GithubReleaseRef | null {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return null
  }
  if (u.hostname.toLowerCase() !== 'github.com') return null
  const parts = u.pathname.split('/').filter((p) => p.length > 0)
  // owner / repo / releases / download / tag / asset
  if (parts.length < 6) return null
  if (parts[2] !== 'releases' || parts[3] !== 'download') return null
  const dec = (s: string): string => {
    try {
      return decodeURIComponent(s)
    } catch {
      return s
    }
  }
  const owner = dec(parts[0])
  const repo = dec(parts[1])
  const tag = dec(parts[4])
  const asset = dec(parts.slice(5).join('/'))
  if (!owner || !repo || !tag || !asset) return null
  return { owner, repo, tag, asset }
}

/** REST URL for the release-by-tag lookup. */
export function releaseApiUrl(ref: GithubReleaseRef): string {
  const enc = encodeURIComponent
  return `https://api.github.com/repos/${enc(ref.owner)}/${enc(ref.repo)}/releases/tags/${enc(ref.tag)}`
}

export interface ReleaseAsset {
  name: string
  digest: string | null
}

/** Extract the asset list (name + digest) from a release JSON payload. */
export function parseReleaseAssets(json: unknown): ReleaseAsset[] {
  if (typeof json !== 'object' || json === null) return []
  const assets = (json as Record<string, unknown>).assets
  if (!Array.isArray(assets)) return []
  const out: ReleaseAsset[] = []
  for (const a of assets) {
    if (typeof a !== 'object' || a === null) continue
    const rec = a as Record<string, unknown>
    const name = typeof rec.name === 'string' ? rec.name : null
    if (!name) continue
    const digest = typeof rec.digest === 'string' ? rec.digest : null
    out.push({ name, digest })
  }
  return out
}

/**
 * The publisher SHA-256 (lowercase hex) for `assetName`, or null when
 * the release does not publish one for that asset. The API digest is
 * "sha256:<hex>"; anything else (other algorithms, malformed) is
 * treated as unavailable rather than guessed at.
 */
export function publisherSha256(assets: ReleaseAsset[], assetName: string): string | null {
  const asset = assets.find((a) => a.name === assetName)
  if (!asset || !asset.digest) return null
  const m = /^sha256:([0-9a-fA-F]{64})$/.exec(asset.digest.trim())
  return m ? m[1].toLowerCase() : null
}
