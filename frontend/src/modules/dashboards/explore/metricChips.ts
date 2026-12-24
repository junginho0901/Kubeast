// Which metric names the AI is told of and which example questions are shown. Nothing here reads from a cluster: the
// names come from the reads the screen already made.
import type { CachedNames } from './source'

// the store sorts the names it finds and cuts at METRIC_NAMES_MAX, so a cluster's kube_* names can fall past the cut of
// the read of every name; a question's own words read the names that hold them and put those first within the 200
const KOREAN_TERMS: Record<string, string> = {
  재시작: 'restart', 메모리: 'memory', 오류: 'error', 에러: 'error', 지연: 'duration', 요청: 'request', 디스크: 'disk', 네트워크: 'network',
  파드: 'pod', 노드: 'node', 컨테이너: 'container', 배포: 'deployment', 볼륨: 'volume',
}
const STOP = new Set(['the', 'and', 'for', 'with', 'what', 'which', 'that', 'how', 'many', 'last', 'hour', 'hours', 'most', 'are', 'were', 'show', 'metric', 'metrics', 'pods', 'default'])
// words in most names of a cluster: they rank a name low and are never the one word a read asks for
const BROAD = new Set(['pod', 'node', 'container', 'cluster', 'namespace', 'time', 'total', 'count', 'status', 'kube'])

/** The words of a question that can be a part of a metric name (lower case, at least 3 letters, a Korean word as its English one). */
export function questionTerms(question: string): string[] {
  const out = new Set<string>()
  const lower = question.toLowerCase()
  for (const [ko, en] of Object.entries(KOREAN_TERMS)) if (lower.includes(ko)) out.add(en)
  for (const w of lower.match(/[a-z][a-z0-9_]{2,}/g) ?? []) if (!STOP.has(w)) out.add(w.length > 5 ? w.replace(/(ed|ing|(?<![si]|(?<!p)u)s)$/, '') : w.replace(/(?<![si]|(?<!p)u)s$/, ''))
  return [...out]
}

/** The one word a read of metric names asks for: the first word of the question that is not a broad one, none when there is none. */
export function searchWord(question: string): string {
  return questionTerms(question).find((t) => !BROAD.has(t)) ?? ''
}

/** At most `limit` names: those holding words of the question first, the one holding more (a specific word weighs ten broad ones) before the one holding fewer, equal ones in the order given; then the rest. */
export function pickMetricNames(question: string, names: string[], limit = 200): string[] {
  const terms = questionTerms(question)
  if (terms.length === 0) return names.slice(0, limit)
  const score = (n: string) => {
    const lower = n.toLowerCase()
    return terms.reduce((s, t) => (lower.includes(t) ? s + (BROAD.has(t) ? 1 : 10) : s), 0)
  }
  const scored = names.map((n, i) => ({ n, i, s: score(n) }))
  scored.sort((a, b) => b.s - a.s || a.i - b.i)
  return scored.slice(0, limit).map((x) => x.n)
}

// The metric names an Explore example question needs, as the cluster must hold them (logs and traces ones need none)
export const QUESTION_NEEDS: Record<'metrics' | 'logs' | 'traces', Partial<Record<'a' | 'b', string[]>>> = {
  metrics: { a: ['container_cpu_usage_seconds_total'], b: ['kube_pod_container_status_restarts_total'] },
  logs: {},
  traces: {},
}

/** Whether an example question is shown: hidden only when the names read are the cluster's whole list and lack a name it needs; names not read yet, or cut, leave it shown. */
export function chipShown(needs: readonly string[] | undefined, known: CachedNames | null | undefined): boolean {
  if (!needs || needs.length === 0) return true
  if (!known || !known.complete) return true
  const have = new Set(known.names)
  return needs.every((n) => have.has(n))
}

/** The Tailwind column classes of a grid of n example questions: three to a row, but 4 as 2 and 2 and 5 as 3 and 2, so no row differs from another by more than one (the literal classes are here for Tailwind to find). */
export function chipGridClass(n: number): string {
  if (n <= 1) return 'grid-cols-1'
  if (n === 2 || n === 4) return 'grid-cols-1 sm:grid-cols-2'
  return 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3'
}
