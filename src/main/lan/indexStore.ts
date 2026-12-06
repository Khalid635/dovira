/**
 * v1.9 (LAN hostel cache) — the shared-file index.
 *
 * One entry per servable file, keyed by SHA-256. Torrent files also
 * carry their infohash + torrent-relative path so a peer holding the
 * same torrent can match files without either side revealing names:
 * the requester sends the paths+sizes from its own metadata, the
 * owner answers with hashes for the matches only.
 *
 * Privacy contract:
 *  - Hash queries answer {sha256, size} — never names.
 *  - Torrent queries answer hashes for files the requester already
 *    named (from its own metadata) — nothing new is revealed.
 *  - The browse list (names included) is served only in 'browse'
 *    privacy mode, which is an explicit opt-in.
 */
import type { DownloadKind, LanBrowseEntry, LanFetchFile } from '../types.ts'
import { isValidContentId, isValidInfoHash } from './netUtil.ts'

export interface IndexEntry {
  sha256: string
  size: number
  name: string
  kind: DownloadKind
  /** Absolute path on this machine (never sent to peers). */
  absPath: string
  downloadId: string
  /** Torrent infohash when the file came from a torrent. */
  infohash: string | null
  /** Torrent-relative path (forward slashes) for torrent files. */
  torrentPath: string | null
}

export class LanIndex {
  private byHash = new Map<string, IndexEntry>()

  get count(): number {
    return this.byHash.size
  }

  add(entry: IndexEntry): void {
    if (!isValidContentId(entry.sha256)) return
    this.byHash.set(entry.sha256, entry)
  }

  removeByDownload(downloadId: string): void {
    for (const [hash, e] of this.byHash) {
      if (e.downloadId === downloadId) this.byHash.delete(hash)
    }
  }

  clear(): void {
    this.byHash.clear()
  }

  get(sha256: string): IndexEntry | null {
    return this.byHash.get(sha256) ?? null
  }

  has(sha256: string): boolean {
    return this.byHash.has(sha256)
  }

  /**
   * Hash-only lookup: which of these hashes do we hold?
   * Answers carry size only — names stay private in every mode.
   */
  queryHashes(hashes: string[]): { sha256: string; size: number }[] {
    const out: { sha256: string; size: number }[] = []
    for (const h of hashes.slice(0, 64)) {
      if (!isValidContentId(h)) continue
      const e = this.byHash.get(h)
      if (e) out.push({ sha256: e.sha256, size: e.size })
    }
    return out
  }

  /**
   * Torrent lookup: the requester lists files from its own metadata
   * (path + size); we answer the SHA-256 for each one we hold under
   * this infohash. A file matches only when path AND size agree, so
   * a same-named different file can never be substituted.
   */
  queryTorrent(infohash: string, files: { path: string; size: number }[]): LanFetchFile[] {
    if (!isValidInfoHash(infohash)) return []
    const mine = new Map<string, IndexEntry>()
    for (const e of this.byHash.values()) {
      if (e.infohash === infohash && e.torrentPath) mine.set(e.torrentPath, e)
    }
    const out: LanFetchFile[] = []
    for (const f of files.slice(0, 512)) {
      const e = mine.get(f.path)
      if (e && e.size === f.size) out.push({ path: f.path, size: e.size, sha256: e.sha256 })
    }
    return out
  }

  /** Browse list (names included) — served only in 'browse' mode. */
  browseList(): LanBrowseEntry[] {
    return [...this.byHash.values()]
      .map((e) => ({ sha256: e.sha256, name: e.name, size: e.size, kind: e.kind }))
      .sort((a, b) => a.name.localeCompare(b.name))
  }

  /** Resolve a content id to the on-disk file (server-side only). */
  resolveFile(sha256: string): { absPath: string; size: number; name: string } | null {
    if (!isValidContentId(sha256)) return null
    const e = this.byHash.get(sha256)
    if (!e) return null
    return { absPath: e.absPath, size: e.size, name: e.name }
  }
}
