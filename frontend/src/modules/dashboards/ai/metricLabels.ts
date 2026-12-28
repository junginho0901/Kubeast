import { ATTRIBUTE_NAMES_MAX, readReason } from '../explore/exploreAi'
import { selectable } from '../explore/completion'
import { namedMetrics, pickAttributeNames } from '../explore/metricChips'
import type { NameAnswer } from '../explore/source'

/** The most metrics one read of label names asks for. */
export const LABEL_METRICS_MAX = 20

/**
 * The label names a Prometheus query task is told, for Explore and the panel editor alike, from one read: of the box's
 * own metric and the listed ones that hold a word of the question, and of every series when there is neither. A
 * histogram's three series are asked as its count one, with the buckets' `le`. `cut` says that a name the query needs
 * may not be here (some listed metric was not read, or the list of metrics was itself cut: `partList`), `failed` why the
 * names were not read.
 */
export async function metricLabelsFor(
  read: (metric: string | readonly string[]) => Promise<NameAnswer>, own: string, metrics: readonly string[], question: string, partList = false,
): Promise<{ names: string[]; failed: string; cut: boolean; missing?: boolean }> {
  const known = new Set([...(own ? [own] : []), ...metrics])
  // the series read for a name: only a base with both buckets and a count is taken for a histogram
  const readAs = (name: string) => {
    const base = /^(.+)_(?:bucket|sum|count)$/.exec(name)?.[1]
    return base && known.has(`${base}_bucket`) && known.has(`${base}_count`) ? `${base}_count` : name
  }
  const named = [...(own ? [own] : []), ...namedMetrics(question, metrics)]
  const asked = [...new Set(named.map(readAs))].filter(selectable).slice(0, LABEL_METRICS_MAX)
  // a histogram read as its count one has `le`, whichever of its three names the question chose
  const bound = asked.some((n) => n.endsWith('_count') && known.has(n.replace(/_count$/, '_bucket')))
  // with no metric asked every series is read, which leaves none out
  const partial = asked.length > 0 && (partList || [...known].some((n) => !asked.includes(readAs(n))))
  try {
    const got = await read(asked.length === 1 ? asked[0] : asked.length === 0 ? '' : asked)
    const all = [...new Set([...got.names.filter((n) => n !== '__name__'), ...(bound && got.names.length > 0 ? ['le'] : [])])]
    const names = pickAttributeNames(question, all, ATTRIBUTE_NAMES_MAX)
    return { names, failed: got.failed ?? '', cut: !!got.truncated || !!got.failed || all.length > names.length || partial, ...(got.missing ? { missing: true } : {}) }
  } catch (err) {
    return { names: [], failed: readReason(err), cut: true }
  }
}
