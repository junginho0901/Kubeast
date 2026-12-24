// The list a transformation is added from: each id with the name Grafana shows for it (those with a form have theirs in
// transformEdit; the others have the options as JSON), and the search over name and id.

import { hasForm, nameOfTransform } from './transformEdit'

// Grafana's names, in ko too; an id with no entry here is shown as its id
const JSON_NAMES: Record<string, string> = {
  filterFieldsByName: 'Filter fields by name', filterByRefId: 'Filter data by query refId', limit: 'Limit', joinByField: 'Join by field',
  seriesToRows: 'Series to rows', concatenate: 'Concatenate fields', labelsToFields: 'Labels to fields', groupBy: 'Group by',
  convertFieldType: 'Convert field type', extractFields: 'Extract fields', histogram: 'Histogram', renameByRegex: 'Rename by regex',
  transpose: 'Transpose', partitionByValues: 'Partition by values', formatString: 'Format string', formatTime: 'Format time',
  order: 'Order fields by name', groupingToMatrix: 'Grouping to matrix', rowsToFields: 'Rows to fields', joinByLabels: 'Join by labels',
  regression: 'Trendline', timeSeriesTable: 'Time series to table', prepareTimeSeries: 'Prepare time series', smoothing: 'Smoothing',
  groupToNestedTable: 'Group to nested tables', heatmap: 'Create heatmap', configFromData: 'Config from query results',
}

export interface TransformChoice {
  value: string
  label: string
}

/** What the list shows for an id: the name for the six with a form, "Name (id)" where Grafana's name is known, else "id (JSON)". */
export function labelOfTransform(id: string): string {
  if (hasForm(id)) return nameOfTransform(id)
  const name = JSON_NAMES[id]
  return name ? `${name} (JSON)` : `${id} (JSON)`
}

/** The ids the search text leaves in: every word of it found in the id or the name, in any case. A blank search leaves them all. */
export function searchTransforms(choices: TransformChoice[], text: string): TransformChoice[] {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return choices
  return choices.filter((c) => {
    const hay = `${c.value} ${c.label}`.toLowerCase()
    return words.every((w) => hay.includes(w))
  })
}
