import { formatUrlFilter, VIEWER_FILTER_PARAM, type AdhocFilter } from '../adhoc'

/** What the AI help (or its undo) puts into the address in one go: the filters in effect, and variables' values by name. */
export interface ViewWrite {
  filters?: AdhocFilter[]
  variables?: Record<string, string[]>
}

/** Writes the whole of `write` into `p`: the filters go to the dashboard's ad hoc variable (`adhocName`, none given means the viewer's own `filter=`), and each variable's values replace its `var-<name>`. The page calls this inside one `setParam`, so an answer is one navigation. */
export function writeView(p: URLSearchParams, write: ViewWrite, adhocName?: string): void {
  if (write.filters) {
    if (adhocName) {
      p.delete(`var-${adhocName}`)
      for (const v of write.filters.length === 0 ? ['|=|'] : write.filters.map(formatUrlFilter)) p.append(`var-${adhocName}`, v)
    } else {
      p.delete(VIEWER_FILTER_PARAM)
      for (const f of write.filters) p.append(VIEWER_FILTER_PARAM, formatUrlFilter(f))
    }
  }
  for (const [name, values] of Object.entries(write.variables ?? {})) {
    p.delete(`var-${name}`)
    for (const v of values) p.append(`var-${name}`, v)
  }
}

/** Takes out of the address what a person picked on this view: every variable's value (`var-*`) and the viewer's own filters. The range, tab, large panel and the rest stay. */
export function clearPicked(p: URLSearchParams): void {
  for (const k of [...new Set([...p.keys()])]) if (k.startsWith('var-') || k === VIEWER_FILTER_PARAM) p.delete(k)
}

/** Whether the address holds something `clearPicked` would take out. */
export const hasPicked = (p: URLSearchParams): boolean => [...p.keys()].some((k) => k.startsWith('var-') || k === VIEWER_FILTER_PARAM)
