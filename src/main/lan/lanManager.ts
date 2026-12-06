/**
 * v1.9 (LAN hostel cache) — LAN orchestration.
 *
 * Owns the server + discovery lifecycle (driven by Settings), the
 * pairing handshakes, the shared-file index, peer lookups, and QR
 * shares. With sharing OFF nothing here runs: no mDNS announcement,
 * no listening port, no index queries.
 *
 * Trust model: pairing is two-sided — both users compare a 6-digit
 * SAS derived from an X25519 shared secret and both must accept.
 * Paired peers authenticate with HMAC signatures; the secret is
 * stored safeStorage-encrypted. Revoking a peer deletes its secret,
 * which immediately cuts off every signed endpoint.
 */
import { existsSync, statSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import QRCode from 'qrcode'
import type { DoviraDb, LanPeerRow } from '../db.ts'
import type { SettingsManager } from '../settings.ts'
import type { TokenCrypto } from '../tokenStore.ts'
import { logMain } from '../logger.ts'
import { LanIndex } from './indexStore.ts'
import { LanServer, type PairInitRequest } from './lanServer.ts'
import { LanDiscovery, type DiscoveredPeer } from './discovery.ts'
import {
  deriveSharedSecret,
  generatePairKeyPair,
  newShareToken,
  sasCode,
  shareTokenHash
} from './pairing.ts'
import {
  lanBrowse,
  lanHello,
  lanPairConfirm,
  lanPairInit,
  lanPairReject,
  lanQueryHashes,
  lanQueryTorrent,
  type LanPeerEndpoint
} from './lanClient.ts'
import {
  magnetInfoHash,
  parseHostPort,
  primaryLanAddress,
  privateBindAddresses
} from './netUtil.ts'
import type {
  DownloadInfo,
  LanBrowseEntry,
  LanOffer,
  LanPairRequest,
  LanPeerInfo,
  LanShareInfo,
  LanStatus,
  LanTorrentOffer,
  Settings,
  ToastEvent
} from '../types.ts'

/** What the manager needs from the download queue. */
export interface LanQueuePort {
  listCompleted(): DownloadInfo[]
  getDownload(id: string): DownloadInfo | null
  /** SHA-256 of a completed download's file (computed + stored on demand). */
  ensureFileSha256(d: DownloadInfo): Promise<string | null>
  /** Absolute path of one torrent file (null when unsafe/missing). */
  torrentFileAbsPath(d: DownloadInfo, torrentPath: string): string | null
  /** Expected SHA-256 for a URL when knowable before download (GitHub digest). */
  expectedHashForUrl(url: string): Promise<string | null>
}

export interface LanManagerDeps {
  db: DoviraDb
  settings: SettingsManager
  tokenCrypto: TokenCrypto
  queue: LanQueuePort
  version: string
  onStatusChanged: () => void
  onPairRequest: (req: LanPairRequest) => void
  toast: (t: ToastEvent) => void
}

interface PendingPair {
  instanceId: string
  displayName: string
  host: string
  port: number
  secret: Buffer
  sas: string
  direction: 'incoming' | 'outgoing'
  peerConfirmed: boolean
  userAccepted: boolean
  manual: boolean
  expiresAt: number
}

interface SeenPeer {
  instanceId: string
  displayName: string
  host: string
  port: number
  manual: boolean
  lastSeenAt: number
}

const PAIR_TTL_MS = 5 * 60_000
const ONLINE_WINDOW_MS = 90_000

export class LanManager {
  private server: LanServer | null = null
  private discovery = new LanDiscovery()
  private index = new LanIndex()
  private seen = new Map<string, SeenPeer>()
  private pending = new Map<string, PendingPair>()
  private autoOffTimer: ReturnType<typeof setTimeout> | null = null
  private autoOffEndsAt: number | null = null
  private manualTimer: ReturnType<typeof setInterval> | null = null
  private syncing = false
  private lastTouchAt = new Map<string, number>()

  private deps: LanManagerDeps
  constructor(deps: LanManagerDeps) {
    this.deps = deps
  }

  // ---------------------------------------------------------------
  // Identity + lifecycle
  // ---------------------------------------------------------------

  private instanceId(): string {
    return this.deps.settings.get().lanInstanceId
  }

  displayName(): string {
    const s = this.deps.settings.get()
    if (s.lanDisplayName) return s.lanDisplayName
    const id = s.lanInstanceId
    return `DOVIRA-PC-${id ? id.replace(/-/g, '').slice(0, 4).toUpperCase() : '0000'}`
  }

  get sharing(): boolean {
    return this.server?.running ?? false
  }

  /** Follow Settings: start/stop server+discovery, rebuild the index. */
  async sync(s: Settings): Promise<void> {
    if (this.syncing) return
    this.syncing = true
    try {
      if (!s.lanSharingEnabled) {
        await this.stopAll()
        return
      }
      // Stable random identity, generated once (never a name/email).
      if (!s.lanInstanceId) {
        this.deps.settings.update({ lanInstanceId: randomUUID() })
        s = this.deps.settings.get()
      }
      const portChanged = this.server !== null && this.server.port !== null && !this.portMatches(s)
      if (!this.server || portChanged) {
        this.server = new LanServer({
          index: this.index,
          privacyMode: () => this.deps.settings.get().lanPrivacyMode,
          peerSecret: (id) => this.peerSecret(id),
          instanceId: s.lanInstanceId,
          displayName: () => this.displayName(),
          version: this.deps.version,
          onPairInit: (req, ip) => this.handlePairInit(req, ip),
          onPairConfirm: (id) => this.handlePairConfirm(id),
          onPairReject: (id) => this.handlePairReject(id),
          pendingSecret: (id) => this.pending.get(id)?.secret ?? null,
          resolveShare: (hash) => this.resolveShare(hash),
          onShareDownload: (hash) => this.deps.db.bumpLanShareCount(hash),
          onPeerContact: (id, ip) => this.handlePeerContact(id, ip),
          speedCapKBps: () => this.deps.settings.get().lanSpeedCapKBps
        })
        const port = await this.server.start(s.lanPort, privateBindAddresses())
        logMain('info', `lan: server listening on port ${port} (private interfaces only)`)
        this.discovery.start({
          instanceId: s.lanInstanceId,
          displayName: this.displayName(),
          port,
          version: this.deps.version,
          onPeerUp: (p) => this.handlePeerUp(p),
          onPeerDown: (id) => this.handlePeerDown(id)
        })
        this.deps.db.pruneLanShares(Date.now())
        void this.rebuildIndex()
        this.startManualPolling()
      } else {
        this.discovery.rename(this.displayName())
      }
      this.armAutoOff(s)
      this.deps.onStatusChanged()
    } catch (err) {
      logMain('error', `lan: could not start — ${(err as Error).message}`)
      this.deps.toast({ key: 'toast.lanStartFailed' })
    } finally {
      this.syncing = false
    }
  }

  private portMatches(s: Settings): boolean {
    if (!this.server?.port) return false
    return this.server.port >= s.lanPort && this.server.port <= s.lanPort + 9
  }

  private async stopAll(): Promise<void> {
    const wasRunning = this.sharing
    this.discovery.stop()
    if (this.server) {
      await this.server.stop()
      this.server = null
    }
    if (this.manualTimer) {
      clearInterval(this.manualTimer)
      this.manualTimer = null
    }
    if (this.autoOffTimer) {
      clearTimeout(this.autoOffTimer)
      this.autoOffTimer = null
    }
    this.autoOffEndsAt = null
    this.pending.clear()
    this.seen.clear()
    this.index.clear()
    if (wasRunning) logMain('info', 'lan: sharing stopped (server + discovery off)')
    this.deps.onStatusChanged()
  }

  async shutdown(): Promise<void> {
    await this.stopAll()
  }

  private armAutoOff(s: Settings): void {
    if (this.autoOffTimer) {
      clearTimeout(this.autoOffTimer)
      this.autoOffTimer = null
    }
    if (s.lanAutoOffMinutes <= 0) {
      this.autoOffEndsAt = null
      return
    }
    const ms = s.lanAutoOffMinutes * 60_000
    this.autoOffEndsAt = Date.now() + ms
    this.autoOffTimer = setTimeout(() => {
      this.autoOffTimer = null
      this.autoOffEndsAt = null
      logMain('info', 'lan: auto-off timer disabled sharing')
      this.deps.settings.update({ lanSharingEnabled: false })
      this.deps.toast({ key: 'toast.lanAutoOff' })
      void this.sync(this.deps.settings.get())
    }, ms)
    this.autoOffTimer.unref?.()
  }

  // ---------------------------------------------------------------
  // Status + peers
  // ---------------------------------------------------------------

  status(): LanStatus {
    const now = Date.now()
    const peers = new Map<string, LanPeerInfo>()
    for (const row of this.deps.db.listLanPeers()) {
      const seenPeer = this.seen.get(row.instanceId)
      peers.set(row.instanceId, {
        instanceId: row.instanceId,
        displayName: seenPeer?.displayName || row.displayName,
        host: seenPeer?.host ?? row.host,
        port: seenPeer?.port ?? row.port,
        paired: true,
        online: seenPeer ? now - seenPeer.lastSeenAt < ONLINE_WINDOW_MS : false,
        manual: row.manual,
        pairedAt: row.pairedAt,
        lastSeenAt: seenPeer?.lastSeenAt ?? row.lastSeenAt
      })
    }
    for (const p of this.seen.values()) {
      if (peers.has(p.instanceId)) continue
      peers.set(p.instanceId, {
        instanceId: p.instanceId,
        displayName: p.displayName,
        host: p.host,
        port: p.port,
        paired: false,
        online: now - p.lastSeenAt < ONLINE_WINDOW_MS,
        manual: p.manual,
        pairedAt: null,
        lastSeenAt: p.lastSeenAt
      })
    }
    // Manual entries not yet resolved to an instance id.
    const s = this.deps.settings.get()
    for (const entry of s.lanManualPeers) {
      const hp = parseHostPort(entry)
      if (!hp) continue
      const resolved = [...peers.values()].some((p) => p.host === hp.host && p.port === hp.port)
      if (!resolved) {
        peers.set(`manual:${entry}`, {
          instanceId: '',
          displayName: entry,
          host: hp.host,
          port: hp.port,
          paired: false,
          online: false,
          manual: true,
          pairedAt: null,
          lastSeenAt: null
        })
      }
    }
    const pendingPair = [...this.pending.values()][0]
    return {
      sharing: this.sharing,
      port: this.server?.port ?? null,
      instanceId: this.instanceId(),
      displayName: this.displayName(),
      sharedCount: this.index.count,
      peers: [...peers.values()].sort((a, b) =>
        a.paired === b.paired ? a.displayName.localeCompare(b.displayName) : a.paired ? -1 : 1
      ),
      autoOffEndsAt: this.autoOffEndsAt,
      pendingPair: pendingPair
        ? {
            instanceId: pendingPair.instanceId,
            displayName: pendingPair.displayName,
            host: pendingPair.host,
            port: pendingPair.port,
            sas: pendingPair.sas,
            direction: pendingPair.direction
          }
        : null
    }
  }

  private handlePeerUp(peer: DiscoveredPeer): void {
    this.seen.set(peer.instanceId, {
      instanceId: peer.instanceId,
      displayName: peer.displayName,
      host: peer.host,
      port: peer.port,
      manual: false,
      lastSeenAt: Date.now()
    })
    const row = this.deps.db.getLanPeer(peer.instanceId)
    if (row) this.deps.db.touchLanPeer(peer.instanceId, peer.host, peer.port, peer.displayName)
    this.deps.onStatusChanged()
  }

  private handlePeerDown(instanceId: string): void {
    const p = this.seen.get(instanceId)
    if (p) p.lastSeenAt = 0
    this.deps.onStatusChanged()
  }

  private handlePeerContact(instanceId: string, remoteIp: string): void {
    const now = Date.now()
    const last = this.lastTouchAt.get(instanceId) ?? 0
    if (now - last < 30_000) return
    this.lastTouchAt.set(instanceId, now)
    const row = this.deps.db.getLanPeer(instanceId)
    if (row) {
      this.deps.db.touchLanPeer(instanceId, row.host, row.port, row.displayName)
      const seenPeer = this.seen.get(instanceId)
      if (seenPeer) seenPeer.lastSeenAt = now
      else {
        this.seen.set(instanceId, {
          instanceId,
          displayName: row.displayName,
          host: remoteIp,
          port: row.port,
          manual: row.manual,
          lastSeenAt: now
        })
      }
    }
  }

  private startManualPolling(): void {
    if (this.manualTimer) clearInterval(this.manualTimer)
    const poll = async (): Promise<void> => {
      const s = this.deps.settings.get()
      if (!s.lanSharingEnabled) return
      for (const entry of s.lanManualPeers) {
        const hp = parseHostPort(entry)
        if (!hp) continue
        const hello = await lanHello(hp.host, hp.port)
        if (!hello || hello.instanceId === this.instanceId()) continue
        this.seen.set(hello.instanceId, {
          instanceId: hello.instanceId,
          displayName: hello.displayName || entry,
          host: hp.host,
          port: hp.port,
          manual: true,
          lastSeenAt: Date.now()
        })
        const row = this.deps.db.getLanPeer(hello.instanceId)
        if (row) {
          this.deps.db.touchLanPeer(
            hello.instanceId,
            hp.host,
            hp.port,
            hello.displayName || row.displayName
          )
        }
      }
      // Paired peers also get a hello so "online" stays honest even
      // when mDNS is unavailable.
      for (const row of this.deps.db.listLanPeers()) {
        if (this.seen.has(row.instanceId)) continue
        const hello = await lanHello(row.host, row.port)
        if (hello && hello.instanceId === row.instanceId) {
          this.seen.set(row.instanceId, {
            instanceId: row.instanceId,
            displayName: hello.displayName || row.displayName,
            host: row.host,
            port: row.port,
            manual: row.manual,
            lastSeenAt: Date.now()
          })
        }
      }
      this.deps.onStatusChanged()
    }
    void poll()
    this.manualTimer = setInterval(() => void poll(), 30_000)
    this.manualTimer.unref?.()
  }

  // ---------------------------------------------------------------
  // Pairing
  // ---------------------------------------------------------------

  private storeSecret(secret: Buffer): { encrypted: string; plain: string } {
    const hex = secret.toString('hex')
    if (this.deps.tokenCrypto.isAvailable()) {
      try {
        return { encrypted: this.deps.tokenCrypto.encrypt(hex), plain: '' }
      } catch {
        // Fall through to the documented plaintext fallback.
      }
    }
    return { encrypted: '', plain: hex }
  }

  private peerSecret(instanceId: string): Buffer | null {
    const row = this.deps.db.getLanPeer(instanceId)
    if (!row) return null
    if (row.secretEncrypted && this.deps.tokenCrypto.isAvailable()) {
      try {
        const hex = this.deps.tokenCrypto.decrypt(row.secretEncrypted)
        if (/^[0-9a-f]{64}$/.test(hex)) return Buffer.from(hex, 'hex')
      } catch {
        return null
      }
    }
    if (/^[0-9a-f]{64}$/.test(row.secretPlain)) return Buffer.from(row.secretPlain, 'hex')
    return null
  }

  /** Outgoing pairing: we dial the peer and show the SAS for confirm. */
  async pairStart(host: string, port: number): Promise<{ ok: boolean; error?: string }> {
    if (!this.sharing || !this.server?.port) return { ok: false, error: 'sharing-off' }
    const hello = await lanHello(host, port)
    if (!hello) return { ok: false, error: 'unreachable' }
    if (hello.instanceId === this.instanceId()) return { ok: false, error: 'self' }
    if (this.deps.db.getLanPeer(hello.instanceId)) return { ok: false, error: 'already-paired' }
    const keyPair = generatePairKeyPair()
    const init = await lanPairInit(host, port, {
      instanceId: this.instanceId(),
      displayName: this.displayName(),
      pubkey: keyPair.publicKeyB64,
      port: this.server.port
    })
    if (!init) return { ok: false, error: 'unreachable' }
    const secret = deriveSharedSecret(keyPair.privateKey, init.pubkey)
    if (!secret) return { ok: false, error: 'bad-key' }
    const sas = sasCode(secret)
    if (init.sas !== sas) {
      // The two sides derived different secrets — possible MITM.
      logMain('warn', 'lan: pairing SAS mismatch — aborting handshake')
      return { ok: false, error: 'sas-mismatch' }
    }
    const manual = this.deps.settings
      .get()
      .lanManualPeers.some((e) => e === `${host.toLowerCase()}:${port}`)
    const pendingPair: PendingPair = {
      instanceId: hello.instanceId,
      displayName: hello.displayName || init.displayName || host,
      host,
      port,
      secret,
      sas,
      direction: 'outgoing',
      peerConfirmed: false,
      userAccepted: false,
      manual,
      expiresAt: Date.now() + PAIR_TTL_MS
    }
    this.pending.set(hello.instanceId, pendingPair)
    this.emitPairRequest(pendingPair)
    return { ok: true }
  }

  private handlePairInit(
    req: PairInitRequest,
    remoteIp: string
  ): { pubkey: string; sas: string } | { error: string } {
    if (this.deps.db.getLanPeer(req.instanceId)) return { error: 'already-paired' }
    const keyPair = generatePairKeyPair()
    const secret = deriveSharedSecret(keyPair.privateKey, req.pubkey)
    if (!secret) return { error: 'bad-key' }
    const pendingPair: PendingPair = {
      instanceId: req.instanceId,
      displayName: req.displayName || remoteIp,
      host: remoteIp,
      port: req.port,
      secret,
      sas: sasCode(secret),
      direction: 'incoming',
      peerConfirmed: false,
      userAccepted: false,
      manual: false,
      expiresAt: Date.now() + PAIR_TTL_MS
    }
    this.pending.set(req.instanceId, pendingPair)
    this.emitPairRequest(pendingPair)
    return { pubkey: keyPair.publicKeyB64, sas: pendingPair.sas }
  }

  private emitPairRequest(p: PendingPair): void {
    this.deps.onPairRequest({
      instanceId: p.instanceId,
      displayName: p.displayName,
      host: p.host,
      port: p.port,
      sas: p.sas,
      direction: p.direction
    })
    this.deps.onStatusChanged()
  }

  /** The user here compared the SAS and accepted. */
  async pairAccept(instanceId: string): Promise<{ ok: boolean; error?: string }> {
    const p = this.pending.get(instanceId)
    if (!p || p.expiresAt < Date.now()) {
      this.pending.delete(instanceId)
      return { ok: false, error: 'no-pending-pair' }
    }
    p.userAccepted = true
    const sent = await lanPairConfirm(
      { instanceId, host: p.host, port: p.port },
      this.instanceId(),
      p.secret
    )
    if (!sent) {
      // The peer may be mid-restart; pairing completes when their
      // confirm arrives and we retry ours on their accept. Keep the
      // pending entry until expiry.
      logMain('warn', `lan: pair confirm to ${p.displayName} not acknowledged yet`)
    }
    this.maybeCompletePairing(p)
    this.deps.onStatusChanged()
    return { ok: true }
  }

  /** The user here rejected (or cancelled) the handshake. */
  async pairReject(instanceId: string): Promise<boolean> {
    const p = this.pending.get(instanceId)
    if (!p) return false
    this.pending.delete(instanceId)
    await lanPairReject({ instanceId, host: p.host, port: p.port }, this.instanceId(), p.secret)
    this.deps.onStatusChanged()
    return true
  }

  private handlePairConfirm(instanceId: string): boolean {
    const p = this.pending.get(instanceId)
    if (!p || p.expiresAt < Date.now()) return false
    p.peerConfirmed = true
    this.maybeCompletePairing(p)
    return true
  }

  private handlePairReject(instanceId: string): boolean {
    const p = this.pending.get(instanceId)
    if (!p) return false
    this.pending.delete(instanceId)
    this.deps.toast({ key: 'toast.lanPairRejected', params: { name: p.displayName } })
    this.deps.onStatusChanged()
    return true
  }

  private maybeCompletePairing(p: PendingPair): void {
    if (!p.peerConfirmed || !p.userAccepted) return
    const stored = this.storeSecret(p.secret)
    const row: LanPeerRow = {
      instanceId: p.instanceId,
      displayName: p.displayName,
      host: p.host,
      port: p.port,
      secretEncrypted: stored.encrypted,
      secretPlain: stored.plain,
      pairedAt: Date.now(),
      lastSeenAt: Date.now(),
      manual: p.manual
    }
    this.deps.db.upsertLanPeer(row)
    this.pending.delete(p.instanceId)
    this.seen.set(p.instanceId, {
      instanceId: p.instanceId,
      displayName: p.displayName,
      host: p.host,
      port: p.port,
      manual: p.manual,
      lastSeenAt: Date.now()
    })
    logMain('info', `lan: paired with ${p.displayName} (${p.host}:${p.port})`)
    this.deps.toast({ key: 'toast.lanPaired', params: { name: p.displayName } })
    this.deps.onStatusChanged()
  }

  revokePeer(instanceId: string): boolean {
    const existed = this.deps.db.getLanPeer(instanceId) !== null
    this.deps.db.deleteLanPeer(instanceId)
    this.pending.delete(instanceId)
    this.deps.onStatusChanged()
    return existed
  }

  // ---------------------------------------------------------------
  // Index
  // ---------------------------------------------------------------

  private async rebuildIndex(): Promise<void> {
    this.index.clear()
    for (const d of this.deps.queue.listCompleted()) {
      await this.indexDownload(d)
    }
    this.deps.onStatusChanged()
  }

  /** Add one completed download's file(s) to the shared index. */
  async indexDownload(d: DownloadInfo): Promise<void> {
    if (!this.sharing || d.status !== 'completed') return
    if (d.torrentFiles.length > 0 && d.torrentInfoHash) {
      for (const f of d.torrentFiles) {
        if (!d.torrentSelected.includes(f.index)) continue
        const absPath = this.deps.queue.torrentFileAbsPath(d, f.path)
        if (!absPath || !existsSync(absPath)) continue
        const sha = await this.hashFile(absPath)
        if (!sha) continue
        this.index.add({
          sha256: sha,
          size: statSync(absPath).size,
          name: f.path.split('/').pop() ?? d.filename,
          kind: d.kind,
          absPath,
          downloadId: d.id,
          infohash: d.torrentInfoHash,
          torrentPath: f.path
        })
      }
    } else {
      if (!existsSync(d.savePath)) return
      const sha = d.sha256 ?? (await this.deps.queue.ensureFileSha256(d))
      if (!sha) return
      this.index.add({
        sha256: sha,
        size: statSync(d.savePath).size,
        name: d.filename,
        kind: d.kind,
        absPath: d.savePath,
        downloadId: d.id,
        infohash: null,
        torrentPath: null
      })
    }
    this.deps.onStatusChanged()
  }

  private hashCache = new Map<string, { size: number; mtimeMs: number; sha: string }>()

  private async hashFile(absPath: string): Promise<string | null> {
    try {
      const st = statSync(absPath)
      const cached = this.hashCache.get(absPath)
      if (cached && cached.size === st.size && cached.mtimeMs === st.mtimeMs) return cached.sha
      const { sha256File } = await import('../checksum.ts')
      const sha = (await sha256File(absPath)).toLowerCase()
      this.hashCache.set(absPath, { size: st.size, mtimeMs: st.mtimeMs, sha })
      return sha
    } catch {
      return null
    }
  }

  onDownloadCompleted(d: DownloadInfo): void {
    void this.indexDownload(d)
  }

  onDownloadRemoved(id: string): void {
    this.index.removeByDownload(id)
    this.deps.onStatusChanged()
  }

  // ---------------------------------------------------------------
  // Lookups + browse
  // ---------------------------------------------------------------

  private onlinePairedPeers(): { endpoint: LanPeerEndpoint; secret: Buffer; name: string }[] {
    const out: { endpoint: LanPeerEndpoint; secret: Buffer; name: string }[] = []
    for (const row of this.deps.db.listLanPeers()) {
      const secret = this.peerSecret(row.instanceId)
      if (!secret) continue
      const seenPeer = this.seen.get(row.instanceId)
      out.push({
        endpoint: {
          instanceId: row.instanceId,
          host: seenPeer?.host ?? row.host,
          port: seenPeer?.port ?? row.port
        },
        secret,
        name: seenPeer?.displayName || row.displayName
      })
    }
    return out
  }

  /** Endpoint + secret for a paired peer (fetch path). */
  peerAccess(instanceId: string): { endpoint: LanPeerEndpoint; secret: Buffer } | null {
    const row = this.deps.db.getLanPeer(instanceId)
    if (!row) return null
    const secret = this.peerSecret(instanceId)
    if (!secret) return null
    const seenPeer = this.seen.get(instanceId)
    return {
      endpoint: {
        instanceId,
        host: seenPeer?.host ?? row.host,
        port: seenPeer?.port ?? row.port
      },
      secret
    }
  }

  /**
   * Ask paired peers whether they hold the file this URL will
   * produce. The expected hash comes from the user's pasted SHA or
   * the GitHub publisher digest — without one, there is nothing
   * privacy-safe to ask about, so the answer is null.
   */
  async lookup(url: string, sha256Override?: string | null): Promise<LanOffer | null> {
    if (!this.sharing) return null
    let hash: string | null = null
    if (sha256Override && /^[0-9a-fA-F]{64}$/.test(sha256Override.trim())) {
      hash = sha256Override.trim().toLowerCase()
    } else {
      hash = await this.deps.queue.expectedHashForUrl(url)
    }
    if (!hash) return null
    for (const peer of this.onlinePairedPeers()) {
      const found = await lanQueryHashes(peer.endpoint, this.instanceId(), peer.secret, [hash])
      const hit = found.find((f) => f.sha256 === hash)
      if (hit) {
        return {
          peerId: peer.endpoint.instanceId,
          peerName: peer.name,
          sha256: hash,
          size: hit.size
        }
      }
    }
    return null
  }

  /** Torrent lookup: best peer coverage for the selected files. */
  async lookupTorrent(d: DownloadInfo): Promise<LanTorrentOffer | null> {
    if (!this.sharing) return null
    const infohash = d.torrentInfoHash ?? magnetInfoHash(d.url)
    if (!infohash) return null
    const selected = d.torrentFiles
      .filter((f) => d.torrentSelected.includes(f.index))
      .map((f) => ({ path: f.path, size: f.length }))
    if (selected.length === 0) return null
    let best: LanTorrentOffer | null = null
    let bestBytes = -1
    for (const peer of this.onlinePairedPeers()) {
      const files = await lanQueryTorrent(
        peer.endpoint,
        this.instanceId(),
        peer.secret,
        infohash,
        selected
      )
      if (files.length === 0) continue
      const bytes = files.reduce((a, f) => a + f.size, 0)
      const complete = files.length === selected.length
      if ((complete && !best?.complete) || bytes > bestBytes) {
        best = { peerId: peer.endpoint.instanceId, peerName: peer.name, files, complete }
        bestBytes = bytes
        if (complete) break
      }
    }
    return best
  }

  async browse(instanceId: string): Promise<LanBrowseEntry[] | null> {
    const access = this.peerAccess(instanceId)
    if (!access) return null
    return lanBrowse(access.endpoint, this.instanceId(), access.secret)
  }

  // ---------------------------------------------------------------
  // QR shares
  // ---------------------------------------------------------------

  private resolveShare(tokenHash: string): { absPath: string; size: number; name: string } | null {
    const share = this.deps.db.getLanShare(tokenHash)
    if (!share || share.revoked || share.expiresAt <= Date.now()) return null
    const d = this.deps.queue.getDownload(share.downloadId)
    if (!d || d.status !== 'completed' || !existsSync(d.savePath)) return null
    // Multi-file torrents have no single file to serve.
    if (d.torrentFiles.length > 1) return null
    return { absPath: d.savePath, size: statSync(d.savePath).size, name: d.filename }
  }

  async createShare(downloadId: string, minutes: number): Promise<LanShareInfo | null> {
    if (!this.sharing || !this.server?.port) return null
    const d = this.deps.queue.getDownload(downloadId)
    if (!d || d.status !== 'completed' || !existsSync(d.savePath)) return null
    if (d.torrentFiles.length > 1) return null
    const mins = [15, 60, 360, 1440].includes(minutes) ? minutes : 60
    // One active link per file — a new share revokes the old one.
    this.deps.db.revokeLanSharesFor(downloadId)
    const token = newShareToken()
    const expiresAt = Date.now() + mins * 60_000
    this.deps.db.insertLanShare({
      tokenHash: shareTokenHash(token),
      downloadId,
      expiresAt,
      createdAt: Date.now()
    })
    const host = primaryLanAddress() ?? '127.0.0.1'
    const url = `http://${host}:${this.server.port}/share/${token}`
    const qrDataUrl = await QRCode.toDataURL(url, { margin: 1, width: 320 })
    logMain('info', `lan: QR share created for ${d.filename} (${mins} min)`)
    return { downloadId, url, qrDataUrl, expiresAt, downloadCount: 0 }
  }

  shareStatus(downloadId: string): { expiresAt: number; downloadCount: number } | null {
    const share = this.deps.db.activeLanShareFor(downloadId, Date.now())
    if (!share) return null
    return { expiresAt: share.expiresAt, downloadCount: share.downloadCount }
  }

  stopShare(downloadId: string): boolean {
    const before = this.deps.db.activeLanShareFor(downloadId, Date.now())
    this.deps.db.revokeLanSharesFor(downloadId)
    return before !== null
  }
}
