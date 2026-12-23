import type { QueryStore } from '../completion'

/** Which builder a store has: the log stores' and the trace store's; PromQL has none. */
export const builderFor = (store: QueryStore): 'log' | 'tempo' | null => (store === 'loki' || store === 'victorialogs' ? 'log' : store === 'tempo' ? 'tempo' : null)
