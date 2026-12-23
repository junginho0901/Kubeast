import type { PanelResult } from '../../panels/common'
import { shapeOfFrames, suggestKinds, type KindSuggestion, type ResultShape } from './suggest'

// The kinds that suit an answer the preview has already read: its shape, never a new read. A query kind that draws
// lines or traces says so itself; numbers are read from the frames.

/** The shape of the answer of a panel's queries; null before any answer. */
export function shapeOfResult(result: PanelResult | null, opts: { instant?: boolean } = {}): ResultShape | null {
  if (!result) return null
  const numbers = shapeOfFrames(result.frames, opts)
  if (result.logs.length > 0 && result.frames.length === 0) return { ...numbers, data: 'logs' }
  if ((result.traces?.length ?? 0) > 0 || result.trace) return { ...numbers, data: 'traces' }
  return numbers
}

// the kinds the preview can draw from the answer, so a candidate is never one the editor cannot show
const DRAWABLE = new Set(['timeseries', 'stat', 'gauge', 'bargauge', 'table', 'logs', 'traces', 'heatmap', 'histogram', 'barchart', 'piechart', 'state-timeline', 'status-history', 'trend', 'xychart', 'candlestick', 'datagrid', 'boxplot', 'hostmap', 'flamegraph', 'geomap', 'slo'])

/** The suggestions for an answer, best first, each a kind the editor draws. */
export function suggestionsFor(result: PanelResult | null, opts: { instant?: boolean } = {}): KindSuggestion[] {
  const shape = shapeOfResult(result, opts)
  return shape ? suggestKinds(shape).filter((s) => DRAWABLE.has(s.kind)) : []
}
