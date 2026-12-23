import type { Panel } from '../model'
import { fieldFor, type PanelResult } from './common'
import SeriesTable from './SeriesTable'

/** The values a panel read, one row a series, in the panel's units: what the menu's "Inspect data" shows for a kind with no table of its own. Nothing is read here. */
export default function FramesTable({ panel, title, result }: { panel: Panel; title: string; result: PanelResult }) {
  const fields = result.frames.map((f, i) => fieldFor(panel, f, i))
  return <SeriesTable fields={fields} frames={result.frames} caption={title} />
}
