import { ATTRIBUTE_NAMES_MAX, readReason } from '../explore/exploreAi'
import { namedMetrics, pickAttributeNames } from '../explore/metricChips'
import type { NameAnswer } from '../explore/source'

/** The most metrics one read of label names asks for. */
export const LABEL_METRICS_MAX = 20

/**
 * The label names a Prometheus query task is told, for Explore and the panel editor alike, from one read: of the box's
 * own metric and the listed ones that hold a word of the question, and of every series when there is neither. `cut` says
 * that a name the query needs may not be here, `failed` why the names were not read.
 */
export async function metricLabelsFor(
  read: (metric: string | readonly string[]) => Promise<NameAnswer>, own: string, metrics: readonly string[], question: string,
): Promise<{ names: string[]; failed: string; cut: boolean; missing?: boolean }> {
  const wanted = [...new Set([...(own ? [own] : []), ...namedMetrics(question, metrics)])]
  const asked = wanted.slice(0, LABEL_METRICS_MAX)
  try {
    const got = await read(asked.length === 1 ? asked[0] : asked.length === 0 ? '' : asked)
    const all = got.names.filter((n) => n !== '__name__')
    const names = pickAttributeNames(question, all, ATTRIBUTE_NAMES_MAX)
    return { names, failed: got.failed ?? '', cut: !!got.truncated || !!got.failed || all.length > names.length || wanted.length > asked.length, ...(got.missing ? { missing: true } : {}) }
  } catch (err) {
    return { names: [], failed: readReason(err), cut: true }
  }
}
