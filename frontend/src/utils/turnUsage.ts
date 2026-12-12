import type { TFunction } from 'i18next'

// The token usage an assistant answer keeps of its turn (messages.usage, written by ai-service): the same sums as
// the turn's ai.chat.complete audit row.
export interface TurnUsage {
  prompt_tokens?: number
  completion_tokens?: number
  cached_tokens?: number
  model_calls?: number
  model?: string | null
  // an answer the user stopped part way (saved by the page, session-service keeps only this marker)
  stopped?: boolean
  // an answer an error ended part way (saved by ai-service, next to the tokens the provider had reported)
  failed?: boolean
  // the turn's model calls a fallback model took over, in order (ai-service model_fallback): which setting failed, which
  // one answered in its place, and why (rate, unavailable, credit, auth, busy). Absent when none was handed over.
  fallback?: Array<{ from?: string | null; to?: string | null; kind?: string | null }> | null
}

// "Answered by B — A failed (rate limited)" under the answer, one clause for each hand-over; nothing when the answer
// came from the model first asked, so a setup with no fallback list draws nothing.
export function fallbackText(t: TFunction, usage?: TurnUsage | null): string | null {
  const steps = (usage?.fallback ?? []).filter((s) => s && s.from && s.to)
  if (steps.length === 0) return null
  return steps
    .map((s) => t('aiChat.fallback.line', {
      from: s.from,
      to: s.to,
      reason: t(`aiChat.fallback.kind.${s.kind}`, { defaultValue: String(s.kind || '?') }),
    }))
    .join(' · ')
}

// The meter's share of the model's context, 0 to 100, from the last call's input tokens and the setting's context
// size; nothing unless both are known and positive (a setting with no context size draws no meter).
export function contextPercent(used?: number | null, limit?: number | null): number | null {
  if (typeof used !== 'number' || typeof limit !== 'number' || !(used >= 0) || !(limit > 0)) return null
  return Math.min(100, Math.round((used / limit) * 100))
}

// "In 15,041 · out 120 tokens · 99% cached" under the answer; the tooltip names the model calls and the model.
// A stopped answer says so instead: its last model call never reported tokens.
export function turnUsageText(t: TFunction, usage?: TurnUsage | null): { text: string; title: string } | null {
  if (usage?.stopped) return { text: t('aiChat.turnUsage.stopped'), title: t('aiChat.turnUsage.stoppedTitle') }
  if (usage?.failed) {
    const reported = typeof usage.prompt_tokens === 'number' && typeof usage.completion_tokens === 'number'
    const tokens = reported ? ` · ${t('aiChat.turnUsage.line', { prompt: usage.prompt_tokens!.toLocaleString(), completion: usage.completion_tokens!.toLocaleString() })}` : ''
    return { text: `${t('aiChat.turnUsage.failed')}${tokens}`, title: t('aiChat.turnUsage.failedTitle') }
  }
  if (!usage || typeof usage.prompt_tokens !== 'number' || typeof usage.completion_tokens !== 'number') return null
  let text = t('aiChat.turnUsage.line', {
    prompt: usage.prompt_tokens.toLocaleString(),
    completion: usage.completion_tokens.toLocaleString(),
  })
  if (usage.prompt_tokens > 0 && typeof usage.cached_tokens === 'number') {
    text += t('aiChat.turnUsage.cached', { pct: Math.round((usage.cached_tokens / usage.prompt_tokens) * 100) })
  }
  const title = t('aiChat.turnUsage.calls', { count: usage.model_calls ?? 0, model: usage.model || '-' })
  return { text, title }
}
