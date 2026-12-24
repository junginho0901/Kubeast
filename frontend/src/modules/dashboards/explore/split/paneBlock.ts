// Whether the second pane may read, by the rules of the first: nothing is sent to a store the cluster lacks or the
// person may not read, to a log store that is not the cluster's, to a store of a kind not yet known, or a TraceQL
// metrics query to Jaeger. The reason is the key of the line the pane shows.

import type { QueryStore } from '../completion'
import { isTraceQLMetrics } from '../../queries'

export type PaneBlock = '' | 'missing' | 'otherLogStore' | 'unreadable' | 'waited' | 'jaeger'

export interface PaneStores {
  standing: 'ok' | 'wait' | 'missing'
  logStore: 'loki' | 'victorialogs' | 'unreadable' | null
  traceStore: string | null
}

export function paneBlock(store: QueryStore, expr: string, s: PaneStores): PaneBlock {
  if (s.standing === 'missing') return 'missing'
  const logs = store === 'loki' || store === 'victorialogs'
  if (logs && (s.logStore === 'loki' || s.logStore === 'victorialogs') && store !== s.logStore) return 'otherLogStore'
  if (logs && s.logStore === 'unreadable') return 'unreadable'
  if (store === 'tempo' && s.traceStore === 'unreadable') return 'unreadable'
  if (s.standing === 'wait' || (logs && s.logStore === null) || (store === 'tempo' && s.traceStore === null)) return 'waited'
  if (store === 'tempo' && s.traceStore === 'jaeger' && isTraceQLMetrics(expr)) return 'jaeger'
  return ''
}
