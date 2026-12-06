/**
 * v1.9 (LAN hostel cache) — mDNS discovery via bonjour-service.
 *
 * Publishes `_dovira._tcp` with a TXT record carrying only the app
 * version and the random instance id (never a name or email — the
 * display name rides the service name, which the user controls).
 * Browses the same type and reports peers up/down. Manual IP:port
 * peers (lanManager) cover routers with AP isolation, where mDNS
 * multicast never crosses between clients.
 */
import { Bonjour, type Service } from 'bonjour-service'

export interface DiscoveredPeer {
  instanceId: string
  displayName: string
  host: string
  port: number
  version: string
}

export interface DiscoveryOpts {
  instanceId: string
  displayName: string
  port: number
  version: string
  onPeerUp: (peer: DiscoveredPeer) => void
  onPeerDown: (instanceId: string) => void
}

function peerFromService(service: Service): DiscoveredPeer | null {
  const txt = (service.txt ?? {}) as Record<string, string>
  const instanceId = typeof txt.id === 'string' ? txt.id : ''
  if (!instanceId) return null
  const addresses = (service.addresses ?? []).filter((a) => !a.includes(':'))
  const host = addresses[0] ?? service.referer?.address ?? service.host ?? ''
  if (!host || !service.port) return null
  return {
    instanceId,
    displayName: service.name || 'DOVIRA',
    host,
    port: service.port,
    version: typeof txt.v === 'string' ? txt.v : ''
  }
}

export class LanDiscovery {
  private bonjour: Bonjour | null = null
  private published: ReturnType<Bonjour['publish']> | null = null
  private browser: ReturnType<Bonjour['find']> | null = null
  private opts: DiscoveryOpts | null = null

  start(opts: DiscoveryOpts): void {
    this.stop()
    this.opts = opts
    const bonjour = new Bonjour()
    this.bonjour = bonjour
    this.published = bonjour.publish({
      name: opts.displayName,
      type: 'dovira',
      port: opts.port,
      txt: { v: opts.version, id: opts.instanceId }
    })
    const browser = bonjour.find({ type: 'dovira' }, (service: Service) => {
      const peer = peerFromService(service)
      if (peer && peer.instanceId !== opts.instanceId) opts.onPeerUp(peer)
    })
    browser.on('down', (service: Service) => {
      const peer = peerFromService(service)
      if (peer && peer.instanceId !== opts.instanceId) opts.onPeerDown(peer.instanceId)
    })
    this.browser = browser
  }

  /** Re-publish under a new display name (Settings rename). */
  rename(displayName: string): void {
    if (!this.opts || !this.bonjour) return
    this.opts = { ...this.opts, displayName }
    if (this.published) {
      try {
        this.published.stop?.()
      } catch {
        // Best-effort — a stale announcement expires on its own.
      }
    }
    this.published = this.bonjour.publish({
      name: displayName,
      type: 'dovira',
      port: this.opts.port,
      txt: { v: this.opts.version, id: this.opts.instanceId }
    })
  }

  stop(): void {
    try {
      this.browser?.stop()
    } catch {
      // Already stopped.
    }
    try {
      this.published?.stop?.()
    } catch {
      // Already stopped.
    }
    try {
      this.bonjour?.destroy()
    } catch {
      // Already destroyed.
    }
    this.browser = null
    this.published = null
    this.bonjour = null
    this.opts = null
  }
}
