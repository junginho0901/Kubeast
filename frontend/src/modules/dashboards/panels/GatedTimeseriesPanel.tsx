import { SERIES_GATE_LIMITS, seriesCounts, seriesViewKey } from '../bigPicture'
import SizeGate from '../SizeGate'
import type { PanelProps } from './common'
import TimeseriesPanel from './TimeseriesPanel'

/** A time series panel that waits for "Show anyway" when its answer has more series or points than a browser draws without stalling. */
export default function GatedTimeseriesPanel(props: PanelProps) {
  return (
    <SizeGate counts={seriesCounts(props.result.frames)} limits={SERIES_GATE_LIMITS} noun="series" viewKey={seriesViewKey(props.panel.queries, props.fromMs, props.toMs, props.variablesKey)}>
      <TimeseriesPanel {...props} />
    </SizeGate>
  )
}
