import type { PanelProps } from './common'
import TraceWaterfall from '../traces/TraceWaterfall'
import { storeOfPanel } from '../traces/storeRank'
import { waterfallStart } from '../traces/spanFilters'
import { putValues } from '../variables'

// A traces panel: the one trace its query names (a trace ID, often $traceId), as a waterfall of its spans in the
// reader's scope (TraceWaterfall). Grafana's traces panel shows one trace; a search's traces go in a table panel.
export default function TracesPanel({ panel, result, cluster, writeText }: PanelProps) {
  if (!result.trace) return null
  // the saved span filters hold the dashboard's variables, written in as words (each value held apart, put in after)
  const write = writeText ? (s: string) => { const held = writeText(s); return putValues(held.text, held.values) } : undefined
  // the comparison reads the store the panel's query names (none: the default store); queries naming different stores have no one
  const start = waterfallStart(panel, write)
  // the saved filters are the waterfall's first state; a variable changed while the panel is open starts it again from the new filters
  // a size container, so the waterfall leaves out its controls where the panel is too small for them
  return (
    <div className="h-full min-h-0 [container-type:size] [[data-fit-height]_&]:[container-type:normal]">
      <TraceWaterfall key={JSON.stringify(start ?? null)} trace={result.trace} cluster={cluster ?? ''} store={storeOfPanel(panel.queries)} start={start} />
    </div>
  )
}
