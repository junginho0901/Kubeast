import type { TurnUsage } from '@/utils/turnUsage'

// The input tokens of an AI help request, counted before it is sent and with no model call: what the screen sends (the
// panel's names and queries, the person's words, the lists of names) as the bytes of its JSON, a token taken as four of
// them. The instructions the server adds are not in it, so it reads "at least about"; the tokens the provider reports
// come back with the answer (`usage`) and are drawn with the same words as a chat answer's (`turnUsageText`).
const BYTES_PER_TOKEN = 4

const encoder = new TextEncoder()

/** The estimate of a text's tokens: its UTF-8 bytes over four, rounded up. */
export const estimateTokens = (text: string): number => Math.ceil(encoder.encode(text).length / BYTES_PER_TOKEN)

/** The estimate of a request body's tokens, or null for a body that is not JSON. */
export function estimateInputTokens(body: unknown): number | null {
  try {
    const text = JSON.stringify(body)
    return typeof text === 'string' ? estimateTokens(text) : null
  } catch {
    return null
  }
}

/** What ai-service answers of the model's usage (`usage_event`). */
export interface AnswerUsage {
  prompt_tokens?: number | null
  completion_tokens?: number | null
  cached_tokens?: number | null
}

/** The usage as a chat answer keeps it, for `turnUsageText`; null when the provider reported none. */
export function turnUsageOf(usage: AnswerUsage | null | undefined, model?: string): TurnUsage | null {
  if (!usage || typeof usage.prompt_tokens !== 'number' || typeof usage.completion_tokens !== 'number' || usage.prompt_tokens + usage.completion_tokens <= 0) return null
  return {
    prompt_tokens: usage.prompt_tokens,
    completion_tokens: usage.completion_tokens,
    ...(typeof usage.cached_tokens === 'number' ? { cached_tokens: usage.cached_tokens } : {}),
    model_calls: 1,
    model: model || null,
  }
}
