/**
 * v1.8 (Signature core) — completion webhook.
 *
 * POSTs a small JSON event when a download completes or fails, so
 * n8n (or anything else) can react: move the file, send a WhatsApp
 * message, log it. Fire-and-forget with a short timeout and one
 * retry — a dead webhook must never stall the queue. The payload
 * carries no secrets (no tokens, no cookies, no headers).
 */
import type { DownloadInfo } from './types.ts'

export interface WebhookEvent {
  event: 'download.completed' | 'download.failed'
  id: string
  filename: string
  url: string
  sizeBytes: number
  path: string | null
  category: string
  error: string | null
  timestamp: string
}

export function buildWebhookEvent(info: DownloadInfo, event: WebhookEvent['event']): WebhookEvent {
  return {
    event,
    id: info.id,
    filename: info.filename,
    url: info.url,
    sizeBytes: info.totalBytes > 0 ? info.totalBytes : info.doneBytes,
    path: info.savePath,
    category: info.category,
    error: info.errorCode,
    timestamp: new Date().toISOString()
  }
}

const TIMEOUT_MS = 5_000

async function postOnce(url: string, body: string): Promise<boolean> {
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'DOVIRA-webhook' },
      body,
      signal: AbortSignal.timeout(TIMEOUT_MS)
    })
    return res.ok
  } catch {
    return false
  }
}

/**
 * Send one event. Retries once after a short pause on failure.
 * Returns whether any attempt got a 2xx — callers log it, nothing
 * blocks on it.
 */
export async function sendWebhook(url: string, event: WebhookEvent): Promise<boolean> {
  if (!url) return false
  const body = JSON.stringify(event)
  if (await postOnce(url, body)) return true
  await new Promise((r) => setTimeout(r, 800))
  return postOnce(url, body)
}
