import type { Panel, Query } from '../../model'
import { fieldFor } from '../../panels/common'
import type { Frame } from '../../queries'
import type { AnalysisSeries } from './types'
import { seriesOfFrames } from './useAnalysis'

// The unit and decimals an analysis card writes a series in: the ones its field has on the panel (defaults and
// overrides). A hidden query has no default unit, which describes what is drawn; an override that names it still counts.
// With a transformation on, what is read is not what the units describe: no query has one.

export interface Written {
  unit?: string
  decimals?: number
}

/** One writing for several series: what they all share; none when their units differ. */
export function agreed(list: Written[]): Written {
  const [first] = list
  if (!first || list.some((w) => w.unit !== first.unit)) return {}
  return { unit: first.unit, ...(list.every((w) => w.decimals === first.decimals) ? { decimals: first.decimals } : {}) }
}

function writtenAs(panel: Panel, frame: Frame, index: number, defaults: boolean): Written {
  const f = fieldFor(defaults ? panel : { ...panel, fieldDefaults: {} }, frame, index)
  return { ...(f.unit && f.unit !== 'none' ? { unit: f.unit } : {}), ...(typeof f.decimals === 'number' ? { decimals: f.decimals } : {}) }
}

const hiddenRefs = (panel: Panel) => new Set((panel.queries ?? []).filter((q) => q.hide).map((q) => q.refId))

/** The series the panel draws (hidden queries left out), each with how it is written. */
export function drawnSeries(panel: Panel, frames: Frame[]): AnalysisSeries[] {
  const hidden = hiddenRefs(panel)
  return frames.filter((f) => !hidden.has(f.refId)).flatMap((f, i) => seriesOfFrames([f]).map((s) => ({ ...s, ...writtenAs(panel, f, i, true) })))
}

const picksWholeQueries = (kind: string) => kind === 'byRefId' || kind === 'byType'

/** How the series read by the queries (what the range comparison and the trends work on) are written. */
export function readWriting(panel: Panel, frames: Frame[]): { ofQuery: (refId: string) => Written; ofSeries: (name: string) => Written } {
  const hidden = hiddenRefs(panel)
  if ((panel.transforms ?? []).some((t) => !t.disabled)) return { ofQuery: () => ({}), ofSeries: () => ({}) }
  const defaults = (refId: string) => !hidden.has(refId)
  const all = frames.map((f, i) => ({ refId: f.refId, name: seriesOfFrames([f])[0]?.name, written: writtenAs(panel, f, i, defaults(f.refId)) }))
  // without a series of the query only an override of the query or of every number can be told: a series' name is unknown
  const queryWide = { ...panel, overrides: (panel.overrides ?? []).filter((o) => picksWholeQueries(o.matcher.kind)) }
  return {
    ofQuery: (refId) => {
      const mine = all.filter((x) => x.refId === refId)
      if (mine.length > 0) return agreed(mine.map((x) => x.written))
      return writtenAs(queryWide, { refId, name: refId, labels: {}, times: [], values: [] }, 0, defaults(refId))
    },
    ofSeries: (name) => agreed(all.filter((x) => x.name === name).map((x) => x.written)),
  }
}

/** The unit of each query where no series is held (what a question to the model says): '' where it cannot be told, so
 * also when an override picking series by something other than their query writes another unit. */
export function queryUnits(panel: Panel, refIds: string[]): string[] {
  const { ofQuery } = readWriting(panel, [])
  const bySeries = (panel.overrides ?? []).filter((o) => !picksWholeQueries(o.matcher.kind)).map((o) => o.set?.unit).filter((u) => typeof u === 'string')
  return refIds.map((refId) => {
    const unit = ofQuery(refId).unit ?? ''
    return bySeries.some((u) => u !== unit) ? '' : unit
  })
}

/** The units of the queries of one request: the one they share, else a note naming each with its query. */
export function unitsSaid(units: string[], refIds: string[]): { unit: string; said: string } {
  const same = new Set(units).size <= 1
  const unit = same ? (units[0] ?? '') : ''
  return { unit, said: !units.some(Boolean) ? '' : same ? `(unit: ${unit}) ` : `(units: ${units.map((u, i) => `${refIds[i]} ${u || 'none'}`).join(', ')}) ` }
}

/** The title and unit of an explanation of one panel: the unit of what its shown queries draw; several are named in
 * front of the title. */
export function explainedUnits(panel: Panel, queries: Query[], title: string, fallback: string): { title: string; unit: string } {
  const refIds = queries.filter((q) => !q.hide).map((q) => q.refId)
  if (refIds.length === 0) return { title, unit: fallback }
  const { unit, said } = unitsSaid(queryUnits(panel, refIds), refIds)
  return { title: unit || !said ? title : `${said}${title}`.slice(0, 200), unit }
}
