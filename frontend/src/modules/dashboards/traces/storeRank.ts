// The state of a span pane's "Compare with the store" (waterfall.ts storePlace): which span it belongs to is part of it, so a
// pane drawn for another span shows nothing of it and an answer that arrives after the person moved on is not kept.

export type StoreRankState =
  | { state: 'idle' }
  | { state: 'reading' }
  | { state: 'done'; low: number | null; high: number | null }
  | { state: 'none' }
  | { state: 'failed'; reason: string }

export type StoreRank = StoreRankState & { spanId: string }

/** What the pane of `spanId` shows of the state it holds: its own, or nothing when the state is another span's. */
export function rankFor(held: StoreRank | null, spanId: string): StoreRankState {
  return held && held.spanId === spanId ? held : { state: 'idle' }
}

/** The state after an answer for `spanId`: the answer when the held state still reads that span, else the held state as it is. */
export function rankAfter(held: StoreRank | null, spanId: string, answer: StoreRankState): StoreRank | null {
  return held && held.state === 'reading' && held.spanId === spanId ? { ...answer, spanId } : held
}

/** Whether a press starts a read: not while that span's read is under way. */
export const mayRead = (held: StoreRank | null, spanId: string): boolean => !(held && held.state === 'reading' && held.spanId === spanId)

/** Where the comparison's read goes: the store the trace was read from, or `undefined` for none (a file, or a named store the panel's address cannot repeat). */
export interface StoreRead { source?: string; namespace?: string; dashboard?: string }

/**
 * The store a traces panel's read goes to: its queries' one store (`source` as written, none = the default store), or null
 * when its visible queries name more than one, so no one store is the trace's.
 */
export function storeOfPanel(queries: readonly { source?: string; hide?: boolean }[] | undefined): StoreRead | null | undefined {
  const sources = new Set((queries ?? []).filter((q) => !q.hide).map((q) => q.source || ''))
  if (sources.size > 1) return null
  const only = [...sources][0]
  return only ? { source: only } : undefined
}

/** Whether the pane offers the comparison: not for a trace read from a file, nor where the read path is not known (`store` null). */
export const canCompare = (fromFile: boolean, store: StoreRead | null | undefined): boolean => !fromFile && store !== null
