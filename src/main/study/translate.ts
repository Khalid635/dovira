/**
 * v2.0 (Study pack) — subtitle translation plumbing.
 *
 * Cues are translated in batches through ONE `ask` function the
 * caller supplies (Gemini with the user's key, or a local
 * Ollama/LM Studio model). The model answers with numbered lines;
 * parsing is strict about count — a batch whose answer does not
 * line up keeps its original cues (never shifted timestamps,
 * never invented text). No provider = no translation, and the UI
 * says so; this module never fakes a result.
 */
import type { TranscriptCue } from '../types.ts'
import { applyTranslations } from './subtitles.ts'

export type AskFn = (prompt: string) => Promise<string | null>

/** Cues per model call — small enough for reliable numbered output. */
export const BATCH_SIZE = 24

export function translationPrompt(batch: TranscriptCue[]): string {
  const lines = batch.map((c, i) => `${i + 1}. ${c.text.replace(/\n/g, ' ')}`).join('\n')
  return (
    'Translate each numbered subtitle line into natural Bangla (Bengali script).\n' +
    'Reply with ONLY the translations, one per line, keeping the same numbers:\n' +
    '1. <translation>\n2. <translation>\n...\n' +
    'Do not add explanations. Keep names, numbers and technical terms as they are.\n\n' +
    lines
  )
}

/**
 * Parse a numbered-lines answer back into per-cue translations.
 * Returns an array aligned with the batch (null = keep original).
 * Lines may use ASCII or Bangla digits; a line without a number
 * is ignored rather than guessed into place.
 */
export function parseTranslationAnswer(answer: string, count: number): (string | null)[] {
  const out: (string | null)[] = new Array(count).fill(null)
  const toAscii = (s: string): string =>
    s.replace(/[০-৯]/g, (d) => String('০১২৩৪৫৬৭৮৯'.indexOf(d)))
  for (const rawLine of answer.split('\n')) {
    const line = rawLine.trim()
    if (!line) continue
    const m = /^(\d{1,4})[.)\]:-]\s*(.+)$/.exec(toAscii(line))
    if (!m) continue
    const idx = Number(m[1]) - 1
    if (idx < 0 || idx >= count) continue
    const text = m[2].trim()
    if (text) out[idx] = text
  }
  return out
}

export interface TranslateResult {
  cues: TranscriptCue[]
  /** Cues that received a translation. */
  translated: number
  /** Batches attempted / batches that produced usable output. */
  batches: number
  batchesOk: number
}

/**
 * Translate all cues through `ask`. Batches run sequentially
 * (quota-friendly, and a local model is single-threaded anyway).
 * A failed batch keeps its originals and the rest still translate.
 */
export async function translateCues(
  cues: TranscriptCue[],
  ask: AskFn,
  batchSize = BATCH_SIZE
): Promise<TranslateResult> {
  const all: (string | null)[] = new Array(cues.length).fill(null)
  let batches = 0
  let batchesOk = 0
  for (let i = 0; i < cues.length; i += batchSize) {
    const batch = cues.slice(i, i + batchSize)
    batches++
    let answer: string | null
    try {
      answer = await ask(translationPrompt(batch))
    } catch {
      answer = null
    }
    if (!answer) continue
    const parsed = parseTranslationAnswer(answer, batch.length)
    let any = false
    parsed.forEach((t, j) => {
      if (t) {
        all[i + j] = t
        any = true
      }
    })
    if (any) batchesOk++
  }
  return {
    cues: applyTranslations(cues, all),
    translated: all.filter((t) => t !== null).length,
    batches,
    batchesOk
  }
}

/**
 * Long-timeout local-model call for translation (the shared
 * askLocalModel caps at 5s — fine for a category guess, too
 * short for a subtitle batch). Same endpoints, 90s budget.
 */
export async function askLocalModelLong(
  s: { enabled: boolean; provider: 'ollama' | 'lmstudio'; endpoint: string; model: string },
  prompt: string
): Promise<string | null> {
  if (!s.enabled || !s.endpoint || !s.model) return null
  const base = s.endpoint.replace(/\/+$/, '')
  try {
    if (s.provider === 'ollama') {
      const res = await fetch(`${base}/api/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: s.model, prompt, stream: false }),
        signal: AbortSignal.timeout(90_000)
      })
      if (!res.ok) return null
      const json = (await res.json()) as { response?: unknown }
      return typeof json.response === 'string' ? json.response : null
    }
    const res = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: s.model,
        messages: [{ role: 'user', content: prompt }],
        temperature: 0
      }),
      signal: AbortSignal.timeout(90_000)
    })
    if (!res.ok) return null
    const json = (await res.json()) as {
      choices?: { message?: { content?: unknown } }[]
    }
    const text = json.choices?.[0]?.message?.content
    return typeof text === 'string' ? text : null
  } catch {
    return null
  }
}
