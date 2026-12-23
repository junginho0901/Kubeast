// The size gate of a big picture (HyperDX's service map gate, 5-6): a drawing with more boxes or lines than the browser
// draws without stalling is not drawn until the person says so ("Show anyway"). The count comes from what was already
// read, so the gate reads nothing; only the drawing waits.

export interface GateLimits {
  nodes: number
  edges: number
}

export const GATE_LIMITS: GateLimits = { nodes: 200, edges: 400 }

/** A time series panel: its series (nodes) and all their points (edges). 200 is the most series the pool answers. */
export const SERIES_GATE_LIMITS: GateLimits = { nodes: 200, edges: 200_000 }

export interface GateCounts {
  nodes: number
  edges: number
}

/** The count a time series panel's gate reads: the series of the answer and all their points. */
export const seriesCounts = (frames: { times: ArrayLike<number> }[]): GateCounts => ({ nodes: frames.length, edges: frames.reduce((n, f) => n + f.times.length, 0) })

/**
 * What "Show anyway" is remembered for. With a view key (the panel's queries and the length of its range, which a
 * refresh keeps) the choice stands while series come and go on every refresh; with none it is for that count alone.
 */
export const gateKey = (counts: GateCounts, viewKey?: string): string => (viewKey !== undefined ? `view:${viewKey}` : `${counts.nodes}/${counts.edges}`)

/**
 * The view a time series panel's choice is for: its queries, the dashboard's variable values (another value can give
 * another number of series) and the length of its range, not where the range ends.
 */
export const seriesViewKey = (queries: unknown, fromMs: number, toMs: number, variables = ''): string => `${JSON.stringify(queries ?? null)}|${variables}|${Math.round((toMs - fromMs) / 1000)}`

/** The chosen values of the dashboard's variables as text, which a view key holds. */
export const variablesKey = (variables: { name: string; value: string[] }[] | undefined): string => JSON.stringify((variables ?? []).map((v) => [v.name, v.value]))

/** Whether a picture of that size waits for the person's go, and which count passed its limit. */
export function gateOf(counts: GateCounts, limits: GateLimits = GATE_LIMITS): { blocked: boolean; over: 'nodes' | 'edges' | null } {
  if (counts.nodes > limits.nodes) return { blocked: true, over: 'nodes' }
  if (counts.edges > limits.edges) return { blocked: true, over: 'edges' }
  return { blocked: false, over: null }
}
