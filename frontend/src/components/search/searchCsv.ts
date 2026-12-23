import { csvLine, csvName } from '@/utils/csv'
import type { SearchResult } from './searchEngine'

// What Advanced Search writes to a file: every result found, in the order the table is sorted, one row each with these
// columns only. Nothing of the object's body goes in (no Secret value, no YAML): the columns come from its metadata.
export const SEARCH_CSV_COLUMNS = ['kind', 'apiVersion', 'namespace', 'name', 'status', 'created', 'labels'] as const

const text = (v: unknown) => (typeof v === 'string' ? v : '')

// the labels as key=value pairs in key order, so the same object reads the same in every file
function labelsOf(raw: SearchResult['raw']): string {
  const labels = (raw?.metadata as { labels?: Record<string, unknown> } | undefined)?.labels
  if (!labels || typeof labels !== 'object') return ''
  return Object.keys(labels).sort().map((k) => `${k}=${text(labels[k])}`).join(';')
}

/** The results as CSV text. `created` is the object's own time (ISO), not the table's age. */
export function searchCsv(results: readonly SearchResult[]): string {
  const rows = results.map((r) => csvLine([
    r.kind,
    text(r.raw?.apiVersion),
    r.namespace && r.namespace !== '-' ? r.namespace : '',
    r.name,
    r.status ?? '',
    text((r.raw?.metadata as { creationTimestamp?: unknown } | undefined)?.creationTimestamp),
    labelsOf(r.raw),
  ]))
  return [csvLine([...SEARCH_CSV_COLUMNS]), ...rows].join('\r\n') + '\r\n'
}

/** The file's name: `-partial` at the end when the read of some type was cut, so the file does not pass for the whole. */
export const searchCsvName = (partial: boolean) => csvName(partial ? 'advanced search partial' : 'advanced search')

/**
 * The file the Download button writes: every result in the order given, named `-partial` when the read of a type was cut
 * or failed, so a file read on its own does not pass for the whole.
 */
export function searchCsvFile(results: readonly SearchResult[], cut: readonly unknown[], failed: readonly unknown[]): { text: string; name: string } {
  return { text: searchCsv(results), name: searchCsvName(cut.length > 0 || failed.length > 0) }
}
