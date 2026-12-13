// Loaded as a module script (options.html uses type="module"), so this
// file is module-scoped — its top-level names cannot collide with the
// service worker's.
// chrome.* types come from ./chrome.d.ts (included via tsconfig).
import { initI18n, t, type ExtLanguage } from './i18n.js'

let LANG: ExtLanguage = 'en'
export {}

const DEFAULT_API_PORT = 17530

const tokenEl = document.getElementById('token') as HTMLInputElement
const portEl = document.getElementById('port') as HTMLInputElement
const statusEl = document.getElementById('status') as HTMLDivElement
const sniffingEl = document.getElementById('sniffing') as HTMLInputElement
const saveBtn = document.getElementById('save') as HTMLButtonElement
const testBtn = document.getElementById('test') as HTMLButtonElement

function setStatus(text: string, ok: boolean | null): void {
  statusEl.textContent = text
  statusEl.className = ok === true ? 'ok' : ok === false ? 'bad' : ''
}

async function load(): Promise<void> {
  LANG = await initI18n(document)
  const items = await chrome.storage.local.get(['token', 'port', 'sniffingEnabled'])
  sniffingEl.checked = items['sniffingEnabled'] !== false
  // Next-level: one-click pairing — the app opens this page as
  // options.html?token=<token>. Pre-fill the token and auto-save it,
  // then strip it from the URL so it never lingers in history.
  // Manual copy-paste stays as the fallback when no token is given.
  const paramToken = new URLSearchParams(location.search).get('token')?.trim() ?? ''
  tokenEl.value =
    paramToken || (typeof items['token'] === 'string' ? (items['token'] as string) : '')
  portEl.value = String(
    typeof items['port'] === 'number' ? (items['port'] as number) : DEFAULT_API_PORT
  )
  if (paramToken) {
    await save()
    setStatus(t(LANG, 'status.paired'), true)
    history.replaceState(null, '', location.pathname)
  }
}

async function save(): Promise<void> {
  const port = Number(portEl.value)
  // v1.2.0: token + port only. The floating-button / intercept switches
  // live in the app (Settings > Setup & diagnostics) and sync here —
  // saving must not overwrite them.
  await chrome.storage.local.set({
    token: tokenEl.value.trim(),
    sniffingEnabled: sniffingEl.checked,
    port: Number.isFinite(port) && port > 0 && port <= 65535 ? Math.floor(port) : DEFAULT_API_PORT
  })
  setStatus(t(LANG, 'status.saved'), true)
}

async function test(): Promise<void> {
  setStatus(t(LANG, 'status.testing'), null)
  try {
    const res = (await chrome.runtime.sendMessage({ type: 'dovira-ping' })) as {
      ok?: boolean
      error?: string
    }
    if (res?.ok) {
      setStatus(t(LANG, 'status.connectedApp'), true)
    } else if (res?.error === 'unauthorized') {
      setStatus(t(LANG, 'status.pairingFailed'), false)
    } else if (res?.error === 'app-not-running') {
      setStatus(t(LANG, 'status.appNotRunning'), false)
    } else {
      setStatus(t(LANG, 'status.couldNotReach'), false)
    }
  } catch {
    setStatus(t(LANG, 'status.couldNotReach'), false)
  }
}

saveBtn.addEventListener('click', () => {
  void save()
})
testBtn.addEventListener('click', () => {
  void test()
})

void load()
