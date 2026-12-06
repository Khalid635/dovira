/**
 * v1.8 (Signature core) — Gemini client for optional rule refinement.
 *
 * Uses the USER'S OWN API key (Settings, stored encrypted via
 * secretStore). The key travels only in the `x-goog-api-key` header
 * to Google's API — never in a URL, never logged. One call per rule
 * parse at most, 10s timeout, any failure returns null and the
 * caller keeps the deterministic local parse.
 */

const TIMEOUT_MS = 10_000
const MODEL = 'gemini-2.5-flash'

/** One prompt to Gemini. Returns the raw text, or null on any failure. */
export async function askGemini(apiKey: string, prompt: string): Promise<string | null> {
  if (!apiKey) return null
  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0, maxOutputTokens: 512 }
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS)
      }
    )
    if (!res.ok) return null
    const json = (await res.json()) as {
      candidates?: { content?: { parts?: { text?: unknown }[] } }[]
    }
    const text = json.candidates?.[0]?.content?.parts?.[0]?.text
    return typeof text === 'string' ? text : null
  } catch {
    return null
  }
}
