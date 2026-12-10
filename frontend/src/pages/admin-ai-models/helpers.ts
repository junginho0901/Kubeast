import { PROVIDER_CATALOG, getDefaultModel, modelNoteText, noToolsText, providerLabel, type ProviderDef } from '@/constants/modelCatalog'
import { DropdownOption } from '@/components/CustomDropdown'

/** The model a pick from a list starts on: the provider's default where the list has it, else the list's first. */
export function listDefault(providerId: string, names: string[]): string {
  const preferred = getDefaultModel(providerId)
  return preferred && names.includes(preferred) ? preferred : names[0] ?? ''
}

const fallbackText = (_key: string, fallback: string) => fallback

export const providerOptions = (tr: (key: string, fallback: string) => string = fallbackText): DropdownOption[] =>
  PROVIDER_CATALOG.map((p) => ({
    value: p.id,
    label: providerLabel(p, tr),
    icon: p.icon,
    testId: `provider-option-${p.id}`,
  }))

// ai-service says why in detail (e.g. audit unavailable); axios' own message only has the status code.
export function modelListError(answered: string | undefined, failed: unknown): string | undefined {
  if (answered) return answered
  if (!failed) return undefined
  const { response, message } = failed as { response?: { data?: { detail?: unknown } }; message?: string }
  const detail = response?.data?.detail
  return (typeof detail === 'string' && detail) || message || String(failed)
}

export function modelOptions(
  provDef: ProviderDef,
  fetched?: { name: string; label?: string }[],
  tr: (key: string, fallback: string) => string = fallbackText,
): DropdownOption[] {
  if (!fetched?.length) {
    return provDef.models.map((m) => ({
      value: m.name,
      label: m.label ?? m.name,
      listHint: m.note && modelNoteText(m.note, tr),
      hint: !m.functionCalling ? noToolsText(tr) : undefined,
      testId: `model-option-${m.name}`,
    }))
  }
  // The provider's list, with the built-in label and tool support where the built-in list knows the model
  return fetched.map((f) => {
    const known = provDef.models.find((m) => m.name === f.name)
    return {
      value: f.name,
      label: f.label ?? known?.label ?? f.name,
      listHint: f.label || !known?.note ? undefined : modelNoteText(known.note, tr),
      hint: known && !known.functionCalling ? noToolsText(tr) : undefined,
      testId: `model-option-${f.name}`,
    }
  })
}

// A model's own limits, kept in its options next to the generation options (ai-service app/services/ai/limits.py).
export const LIMIT_RANGES = { max_tokens: [1, 1_000_000], tool_result_chars: [1_000, 200_000] } as const
export type LimitKey = keyof typeof LIMIT_RANGES
export type LimitsError = LimitKey | 'in_json'

/** The limits as the form's two fields and the other options as the JSON field shows them. */
export function splitLimits(options: Record<string, unknown> | null | undefined) {
  const { max_tokens, tool_result_chars, ...rest } = options ?? {}
  return {
    maxTokens: max_tokens == null ? '' : String(max_tokens),
    toolResultChars: tool_result_chars == null ? '' : String(tool_result_chars),
    rest: Object.keys(rest).length ? rest : null,
  }
}

/** The largest context window a model config may name (ai-service CONTEXT_TOKENS_MAX). */
export const CONTEXT_TOKENS_MAX = 100_000_000

/** The context window field: undefined when empty, null when it is not a whole number from 1 to the largest. */
export function contextTokensValue(text: string): number | undefined | null {
  const v = text.replace(/[,_\s]/g, '')
  if (!v) return undefined
  return /^\d+$/.test(v) && Number(v) >= 1 && Number(v) <= CONTEXT_TOKENS_MAX ? Number(v) : null
}

function limitValue(key: LimitKey, text: string): number | undefined | null {
  const v = text.replace(/[,_\s]/g, '')
  if (!v) return undefined
  const [lo, hi] = LIMIT_RANGES[key]
  return /^\d+$/.test(v) && Number(v) >= lo && Number(v) <= hi ? Number(v) : null
}

/** The options to save: the JSON field's object with the two limits, null when nothing is left. */
export function buildOptions(
  rest: Record<string, unknown> | null,
  maxTokens: string,
  toolResultChars: string,
): { options: Record<string, unknown> | null } | { error: LimitsError } {
  if (rest && Object.keys(LIMIT_RANGES).some((k) => k in rest)) return { error: 'in_json' }
  const options: Record<string, unknown> = { ...(rest ?? {}) }
  for (const [key, text] of [['max_tokens', maxTokens], ['tool_result_chars', toolResultChars]] as const) {
    const v = limitValue(key, text)
    if (v === null) return { error: key }
    if (v !== undefined) options[key] = v
  }
  return { options: Object.keys(options).length ? options : null }
}
