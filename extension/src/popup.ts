import { initI18n, t, type ExtLanguage } from './i18n.js'
import {
  groupResources,
  isSupportedUrl,
  type DisplayResource,
  type SniffedResource
} from './lib.js'

// chrome.* types come from ./chrome.d.ts (included via tsconfig).

let LANG: ExtLanguage = 'en'

interface PageLink {
  url: string
  text: string
}

interface PageImage {
  url: string
  width: number
  height: number
}

/**
 * Runs INSIDE the page (chrome.scripting.executeScript serializes it),
 * so it must be self-contained — no references to outer scope.
 * Collects links + video sources, http(s) only, max 50.
 */
function collectLinks(): PageLink[] {
  const seen = new Set<string>()
  const out: PageLink[] = []
  const push = (url: string, text: string): void => {
    if (out.length >= 50) return
    try {
      const u = new URL(url, location.href)
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return
      if (seen.has(u.href)) return
      seen.add(u.href)
      out.push({ url: u.href, text: text.trim().slice(0, 80) || u.href })
    } catch {
      // Bad URL — skip it.
    }
  }
  for (const a of document.querySelectorAll('a[href]')) {
    push(a.getAttribute('href') ?? '', a.textContent ?? '')
  }
  for (const v of document.querySelectorAll('video[src], video source[src]')) {
    push(v.getAttribute('src') ?? '', 'video')
  }
  return out
}

/** Runs INSIDE the page — self-contained. Page images with real sizes. */
function collectImages(): PageImage[] {
  const seen = new Set<string>()
  const out: PageImage[] = []
  for (const img of document.querySelectorAll('img')) {
    if (out.length >= 50) break
    const src = img.currentSrc || img.src
    if (!src) continue
    try {
      const u = new URL(src, location.href)
      if (u.protocol !== 'http:' && u.protocol !== 'https:') continue
      if (seen.has(u.href)) continue
      const w = img.naturalWidth || 0
      const h = img.naturalHeight || 0
      if (w > 0 && h > 0 && w < 64 && h < 64) continue
      seen.add(u.href)
      out.push({ url: u.href, width: w, height: h })
    } catch {
      // Bad URL — skip it.
    }
  }
  return out
}

const statusEl = document.getElementById('status') as HTMLDivElement
const linksEl = document.getElementById('links') as HTMLDivElement
const emptyTasksEl = document.getElementById('empty-tasks') as HTMLDivElement
const resourcesEl = document.getElementById('resources') as HTMLDivElement
const emptyResourcesEl = document.getElementById('empty-resources') as HTMLDivElement
const imagesEl = document.getElementById('images') as HTMLDivElement
const emptyImagesEl = document.getElementById('empty-images') as HTMLDivElement
const resourcesDownloadBtn = document.getElementById('resources-download') as HTMLButtonElement
const resourcesClearBtn = document.getElementById('resources-clear') as HTMLButtonElement
const imagesDownloadBtn = document.getElementById('images-download') as HTMLButtonElement

function setStatus(text: string, ok: boolean): void {
  statusEl.textContent = text
  statusEl.className = ok ? 'ok' : 'bad'
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  const units = ['KB', 'MB', 'GB']
  let v = n / 1024
  let i = 0
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${v.toFixed(v >= 100 ? 0 : 1)} ${units[i]}`
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname
  } catch {
    return url
  }
}

function fileNameOf(url: string): string {
  try {
    const seg = new URL(url).pathname.split('/').filter(Boolean).pop() ?? url
    return decodeURIComponent(seg).slice(0, 80)
  } catch {
    return url.slice(0, 80)
  }
}

async function ping(): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = (await chrome.runtime.sendMessage({ type: 'dovira-ping' })) as {
      ok?: boolean
      error?: string
    }
    return { ok: res?.ok === true, error: res?.error }
  } catch {
    return { ok: false, error: 'failed' }
  }
}

async function sendUrls(
  urls: string[],
  referer: string | undefined
): Promise<{ sent: number; failed: number }> {
  try {
    const res = (await chrome.runtime.sendMessage({
      type: 'dovira-download-resources',
      urls,
      referer
    })) as { sent?: number; failed?: number } | undefined
    return { sent: res?.sent ?? 0, failed: res?.failed ?? urls.length }
  } catch {
    return { sent: 0, failed: urls.length }
  }
}

function wireTabs(): void {
  const tabs: Array<[string, string]> = [
    ['tab-tasks', 'pane-tasks'],
    ['tab-resources', 'pane-resources'],
    ['tab-images', 'pane-images']
  ]
  for (const [tabId, paneId] of tabs) {
    const tab = document.getElementById(tabId) as HTMLButtonElement
    tab.addEventListener('click', () => {
      for (const [t2, p2] of tabs) {
        ;(document.getElementById(t2) as HTMLButtonElement).classList.toggle('active', t2 === tabId)
        ;(document.getElementById(p2) as HTMLDivElement).hidden = p2 !== paneId
      }
    })
  }
}

function checkboxRow(opts: {
  title: string
  meta: string
  onToggle: (checked: boolean) => void
  onDownload: (btn: HTMLButtonElement) => void
}): HTMLDivElement {
  const row = document.createElement('div')
  row.className = 'row'
  const box = document.createElement('input')
  box.type = 'checkbox'
  box.addEventListener('change', () => opts.onToggle(box.checked))
  const text = document.createElement('span')
  const title = document.createElement('div')
  title.className = 'title'
  title.textContent = opts.title
  title.title = opts.title
  const meta = document.createElement('small')
  meta.textContent = opts.meta
  text.appendChild(title)
  text.appendChild(meta)
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.textContent = t(LANG, 'btn.download')
  btn.addEventListener('click', () => opts.onDownload(btn))
  row.appendChild(box)
  row.appendChild(text)
  row.appendChild(btn)
  return row
}

function downloadOne(url: string, referer: string | undefined, btn: HTMLButtonElement): void {
  if (!isSupportedUrl(url)) return
  btn.disabled = true
  btn.textContent = t(LANG, 'btn.sending')
  void sendUrls([url], referer).then((r) => {
    btn.textContent = r.sent > 0 ? t(LANG, 'btn.sent') : t(LANG, 'btn.failed')
    if (r.sent === 0) btn.disabled = false
  })
}

function kindLabel(r: DisplayResource): string {
  switch (r.kind) {
    case 'hls':
      return t(LANG, 'kind.hls')
    case 'dash':
      return t(LANG, 'kind.dash')
    case 'video':
      return t(LANG, 'kind.video')
    case 'audio':
      return t(LANG, 'kind.audio')
    case 'subtitle':
      return t(LANG, 'kind.subtitle')
    case 'image':
      return t(LANG, 'kind.image')
    default:
      return r.kind
  }
}

async function main(): Promise<void> {
  wireTabs()
  LANG = await initI18n(document)
  const pingRes = await ping()
  if (pingRes.ok) {
    setStatus(t(LANG, 'status.connected'), true)
  } else if (pingRes.error === 'unauthorized') {
    setStatus(t(LANG, 'status.notPaired'), false)
  } else if (pingRes.error === 'app-not-running') {
    setStatus(t(LANG, 'status.appNotRunning'), false)
  } else {
    setStatus(t(LANG, 'status.couldNotReach'), false)
  }

  const tabs = await chrome.tabs.query({ active: true, currentWindow: true })
  const tab = tabs[0]
  if (!tab?.id) {
    emptyTasksEl.hidden = false
    emptyResourcesEl.hidden = false
    emptyResourcesEl.textContent = t(LANG, 'empty.noTab')
    emptyImagesEl.hidden = false
    return
  }
  const tabId = tab.id

  // --- Tasks (existing behavior): page links + video sources. ---
  let links: PageLink[] = []
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: collectLinks
    })
    const first = results[0]?.result as PageLink[] | undefined
    if (Array.isArray(first)) links = first
  } catch {
    // Restricted pages (chrome://, store pages) refuse script injection.
    emptyTasksEl.hidden = false
    emptyTasksEl.textContent = t(LANG, 'empty.linksBlocked')
  }
  if (links.length === 0 && emptyTasksEl.hidden) emptyTasksEl.hidden = false
  for (const link of links) {
    const row = document.createElement('div')
    row.className = 'row'
    const text = document.createElement('span')
    const title = document.createElement('div')
    title.className = 'title'
    title.textContent = link.text
    const url = document.createElement('small')
    url.textContent = hostOf(link.url)
    text.appendChild(title)
    text.appendChild(url)
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.textContent = t(LANG, 'btn.sendToApp')
    btn.addEventListener('click', () => downloadOne(link.url, tab.url, btn))
    row.appendChild(text)
    row.appendChild(btn)
    linksEl.appendChild(row)
  }

  // --- Resources + Images (v1.7 sniffing). ---
  let sniffed: SniffedResource[] = []
  let sniffingEnabled = true
  try {
    const res = (await chrome.runtime.sendMessage({
      type: 'dovira-get-resources',
      tabId
    })) as { resources?: SniffedResource[]; sniffingEnabled?: boolean } | undefined
    if (Array.isArray(res?.resources)) sniffed = res.resources
    sniffingEnabled = res?.sniffingEnabled !== false
  } catch {
    // Worker asleep/old build — fall through to the empty state.
  }
  const display = groupResources(sniffed)
  const media = display.filter((r) => r.kind !== 'image')
  const sniffedImages = display.filter((r) => r.kind === 'image')

  const resourcesTab = document.getElementById('tab-resources') as HTMLButtonElement
  if (media.length > 0)
    resourcesTab.textContent = t(LANG, 'tab.resourcesCount', { n: media.length })

  const selectedResources = new Set<string>()
  const syncResourcesBtn = (): void => {
    resourcesDownloadBtn.disabled = selectedResources.size === 0
    resourcesDownloadBtn.textContent =
      selectedResources.size > 0
        ? t(LANG, 'btn.downloadSelectedCount', { n: selectedResources.size })
        : t(LANG, 'btn.downloadSelected')
  }
  if (media.length === 0) {
    emptyResourcesEl.hidden = false
    emptyResourcesEl.textContent = sniffingEnabled
      ? t(LANG, 'empty.noMedia')
      : t(LANG, 'empty.sniffingOff')
  }
  for (const r of media) {
    const metaParts = [kindLabel(r)]
    if (r.resolution) metaParts.push(r.resolution)
    if (r.size !== null) metaParts.push(formatBytes(r.size))
    if (r.segmentCount > 0)
      metaParts.push(
        r.segmentCount === 1
          ? t(LANG, 'meta.segmentOne')
          : t(LANG, 'meta.segments', { n: r.segmentCount })
      )
    metaParts.push(hostOf(r.url))
    resourcesEl.appendChild(
      checkboxRow({
        title: fileNameOf(r.url),
        meta: metaParts.join(' · '),
        onToggle: (checked) => {
          if (checked) selectedResources.add(r.url)
          else selectedResources.delete(r.url)
          syncResourcesBtn()
        },
        onDownload: (btn) => downloadOne(r.url, tab.url, btn)
      })
    )
  }
  resourcesDownloadBtn.addEventListener('click', () => {
    const urls = [...selectedResources]
    if (urls.length === 0) return
    resourcesDownloadBtn.disabled = true
    resourcesDownloadBtn.textContent = t(LANG, 'btn.sending')
    void sendUrls(urls, tab.url).then((r) => {
      resourcesDownloadBtn.textContent =
        r.failed === 0
          ? t(LANG, 'btn.sentCount', { n: r.sent })
          : t(LANG, 'btn.sentFailed', { sent: r.sent, failed: r.failed })
      syncResourcesBtn()
    })
  })
  resourcesClearBtn.addEventListener('click', () => {
    void chrome.runtime
      .sendMessage({ type: 'dovira-clear-resources', tabId })
      .then(() => {
        resourcesEl.replaceChildren()
        selectedResources.clear()
        syncResourcesBtn()
        emptyResourcesEl.hidden = false
        emptyResourcesEl.textContent = t(LANG, 'empty.cleared')
      })
      .catch(() => undefined)
  })

  // Images: sniffed + DOM-collected (DOM carries real dimensions).
  let domImages: PageImage[] = []
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: collectImages
    })
    const first = results[0]?.result as PageImage[] | undefined
    if (Array.isArray(first)) domImages = first
  } catch {
    // Restricted page — sniffed images may still exist.
  }
  const imageDims = new Map(domImages.map((i) => [i.url, i]))
  const imageUrls = new Map<string, { width: number; height: number; size: number | null }>()
  for (const img of sniffedImages) {
    const dom = imageDims.get(img.url)
    imageUrls.set(img.url, {
      width: dom?.width ?? 0,
      height: dom?.height ?? 0,
      size: img.size
    })
  }
  for (const img of domImages) {
    if (!imageUrls.has(img.url)) {
      imageUrls.set(img.url, { width: img.width, height: img.height, size: null })
    }
  }
  const imagesTab = document.getElementById('tab-images') as HTMLButtonElement
  if (imageUrls.size > 0) imagesTab.textContent = t(LANG, 'tab.imagesCount', { n: imageUrls.size })
  const selectedImages = new Set<string>()
  const syncImagesBtn = (): void => {
    imagesDownloadBtn.disabled = selectedImages.size === 0
    imagesDownloadBtn.textContent =
      selectedImages.size > 0
        ? t(LANG, 'btn.downloadSelectedCount', { n: selectedImages.size })
        : t(LANG, 'btn.downloadSelected')
  }
  if (imageUrls.size === 0) emptyImagesEl.hidden = false
  for (const [url, info] of imageUrls) {
    const metaParts = [t(LANG, 'kind.image')]
    if (info.width > 0 && info.height > 0) metaParts.push(`${info.width}×${info.height}`)
    if (info.size !== null) metaParts.push(formatBytes(info.size))
    metaParts.push(hostOf(url))
    imagesEl.appendChild(
      checkboxRow({
        title: fileNameOf(url),
        meta: metaParts.join(' · '),
        onToggle: (checked) => {
          if (checked) selectedImages.add(url)
          else selectedImages.delete(url)
          syncImagesBtn()
        },
        onDownload: (btn) => downloadOne(url, tab.url, btn)
      })
    )
  }
  imagesDownloadBtn.addEventListener('click', () => {
    const urls = [...selectedImages]
    if (urls.length === 0) return
    imagesDownloadBtn.disabled = true
    imagesDownloadBtn.textContent = t(LANG, 'btn.sending')
    void sendUrls(urls, tab.url).then((r) => {
      imagesDownloadBtn.textContent =
        r.failed === 0
          ? t(LANG, 'btn.sentCount', { n: r.sent })
          : t(LANG, 'btn.sentFailed', { sent: r.sent, failed: r.failed })
      syncImagesBtn()
    })
  })
}

void main()
