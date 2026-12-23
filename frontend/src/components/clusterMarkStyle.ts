import type { ClusterDisplayMark, ClusterMarkColor } from '@/services/api/clusters'

// A cluster's colour and label (PATCH display_mark, `admin.clusters.update`): the screens draw the label beside the name
// with the colour as a dot and a band, so the colour never says it alone. The four colours are the status colours the
// console already has (state-crit, state-warn, state-ok, neutral): no new colour.

export const MARK_COLORS: readonly ClusterMarkColor[] = ['red', 'amber', 'green', 'gray']
export const MARK_LABEL_MAX = 16

/** The class that fills a dot or a band of the colour, and the English name of the colour (a radio's word). */
export const MARK_STYLE: Record<ClusterMarkColor, { fill: string; name: string }> = {
  red: { fill: 'bg-state-crit', name: 'Red' },
  amber: { fill: 'bg-state-warn', name: 'Amber' },
  green: { fill: 'bg-state-ok', name: 'Green' },
  gray: { fill: 'bg-neutral', name: 'Gray' },
}

const hasControl = (s: string) => [...s].some((ch) => {
  const c = ch.codePointAt(0) ?? 0
  return c < 0x20 || (c >= 0x7f && c < 0xa0)
})

/** What the server gave as a mark, or null when it gave none or one that is not whole (a colour without a label draws nothing). */
export function markOf(value: unknown): ClusterDisplayMark | null {
  if (!value || typeof value !== 'object') return null
  const { color, label } = value as Record<string, unknown>
  if (typeof color !== 'string' || !MARK_COLORS.includes(color as ClusterMarkColor)) return null
  if (typeof label !== 'string') return null
  const trimmed = label.trim()
  if (!trimmed || [...trimmed].length > MARK_LABEL_MAX || hasControl(trimmed)) return null
  return { color: color as ClusterMarkColor, label: trimmed }
}

export type MarkProblem = 'label' | 'long' | 'control'

/** What is wrong with the label typed for a colour, the way the server reads it; null when the pair would be saved. */
export function markProblem(color: ClusterMarkColor | '', label: string): MarkProblem | null {
  if (!color) return null
  const trimmed = label.trim()
  if (!trimmed) return 'label'
  if ([...trimmed].length > MARK_LABEL_MAX) return 'long'
  if (hasControl(trimmed)) return 'control'
  return null
}

/**
 * The display_mark a PATCH sends for the choice made, against the cluster's mark now: nothing when it is the same, null to
 * clear one, the object to set or change it.
 */
export function markPatch(current: ClusterDisplayMark | null | undefined, color: ClusterMarkColor | '', label: string): { display_mark?: ClusterDisplayMark | null } {
  const was = markOf(current)
  if (!color) return was ? { display_mark: null } : {}
  const next = { color, label: label.trim() }
  return was && was.color === next.color && was.label === next.label ? {} : { display_mark: next }
}

/** What the chat is told of the selected cluster's mark: nothing for a cluster with none. */
export function markSummary(mark: ClusterDisplayMark | null): string | null {
  return mark ? `cluster label "${mark.label}" (${mark.color})` : null
}
