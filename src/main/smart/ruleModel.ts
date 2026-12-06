/**
 * v1.8 (Signature core) — optional model refinement of batch rules.
 *
 * The deterministic parser (batchRules.ts) handles the common cases
 * with no network. When it leaves fragments unparsed AND the user
 * turned on "refine with a model", the leftovers go to a model:
 * the local Ollama/LM Studio model when enabled (nothing leaves the
 * machine), else Gemini with the user's own key. The model must
 * answer with one JSON object; mergeModelRule validates every field
 * and only fills gaps — the model can never loosen a constraint the
 * local parser already understood.
 */
import type { BatchRule } from '../types.ts'
import { mergeModelRule } from './batchRules.ts'
import { askGemini } from './gemini.ts'
import { askLocalModel, type LocalModelSettings } from './localModel.ts'

const RULE_SCHEMA =
  '{"exactHeight":number|null,"maxHeight":number|null,"minHeight":number|null,' +
  '"maxBytes":number|null,"minBytes":number|null,"formats":string[],"excludeFormats":string[],' +
  '"subtitleLang":string|null,"requireSubtitles":boolean,"maxCount":number|null,' +
  '"maxDurationSec":number|null,"minDurationSec":number|null,"audioOnly":boolean,' +
  '"videoOnly":boolean,"includeKeywords":string[],"excludeKeywords":string[]}'

export function rulePrompt(ruleText: string, unparsed: string[]): string {
  return (
    'Convert this download-filter rule into JSON. The rule may be in English or Bangla.\n' +
    `Full rule: ${ruleText}\n` +
    `Fragments a simple parser could not read: ${unparsed.join(' | ')}\n` +
    `Reply with ONLY one JSON object of exactly this shape: ${RULE_SCHEMA}\n` +
    'Use null/[]/false for anything the rule does not mention. ' +
    'Sizes are bytes (1 GB = 1000000000). Heights are video heights (720p = 720). ' +
    'subtitleLang is a language code like "bn" or "en", or "*" for any.'
  )
}

/** Pull the first JSON object out of a model answer. */
export function extractRuleJson(text: string): unknown {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    return JSON.parse(text.slice(start, end + 1)) as unknown
  } catch {
    return null
  }
}

export interface RuleRefineDeps {
  localModel: LocalModelSettings
  geminiApiKey: string
}

/**
 * Refine `local` (a deterministic parse with unparsed fragments) via
 * a model. Returns the merged rule, or `local` unchanged when no
 * model is available or the answer is unusable.
 */
export async function refineRuleWithModel(
  ruleText: string,
  local: BatchRule,
  deps: RuleRefineDeps
): Promise<BatchRule> {
  if (local.unparsed.length === 0) return local
  const prompt = rulePrompt(ruleText, local.unparsed)
  let answer: string | null = null
  if (deps.localModel.enabled) answer = await askLocalModel(deps.localModel, prompt)
  if (!answer && deps.geminiApiKey) answer = await askGemini(deps.geminiApiKey, prompt)
  if (!answer) return local
  return mergeModelRule(local, extractRuleJson(answer))
}
