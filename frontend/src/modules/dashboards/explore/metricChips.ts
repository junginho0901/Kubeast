// Which metric names the AI is told of and which example questions are shown. Nothing here reads from a cluster by
// itself: the names come from the reads the screen made, or from the read a caller passes in.
import type { MetricInfo } from '../api'
import type { CachedNames } from './source'

// the store sorts the names it finds and cuts at METRIC_NAMES_MAX, so a cluster's kube_* names can fall past the cut of
// the read of every name; a question's own words read the names that hold them and put those first within the 200
const KOREAN_TERMS: Record<string, string> = {
  재시작: 'restart', 메모리: 'memory', 오류: 'error', 에러: 'error', 지연: 'duration', 요청: 'request', 디스크: 'disk', 네트워크: 'network',
  파드: 'pod', 노드: 'node', 컨테이너: 'container', 배포: 'deployment', 볼륨: 'volume',
  네임스페이스: 'namespace', 클러스터: 'cluster', 데몬셋: 'daemonset', 스테이트풀셋: 'statefulset', 크론잡: 'cronjob', 인그레스: 'ingress', 레플리카: 'replica',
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

// the names most questions filter by, under whatever prefix a setup keeps them (k8s_namespace_name, kubernetes.pod_name, resource.service.name, detected_level)
const COMMON_ATTRIBUTE = /(^|[._])(namespace|pod|container|service|app|level|severity|lvl|loglevel)([._](name|text))?$/i

// the endings a word of a question may be without in a name (`failed` for fail, `operations` for operation)
const ENDINGS = ['', 's', 'es', 'ed', 'ing']

/** The names that hold a word of the question which is not a broad one, as a whole word of theirs, in the order given. */
export function namedMetrics(question: string, names: readonly string[]): string[] {
  const terms = questionTerms(question).filter((t) => !BROAD.has(t))
  return names.filter((n) => {
    const parts = new Set(n.split('.').flatMap(partsOf))
    return terms.some((t) => (t.includes('_') ? n.toLowerCase().includes(t) : ENDINGS.some((e) => parts.has(t + e))))
  })
}

/** At most `limit` label or attribute names: a word of the question weighs one over the number of names that hold it, so a word most names hold does not cut off the one name another word means. A cut keeps the common filter names, whatever the question says. */
export function pickAttributeNames(question: string, names: string[], limit: number): string[] {
  const lower = names.map((n) => n.toLowerCase())
  const weights = questionTerms(question).map((t) => ({ t, w: 1 / Math.max(1, lower.filter((n) => n.includes(t)).length) }))
  const scored = names.map((n, i) => ({ n, i, s: weights.reduce((s, { t, w }) => (lower[i].includes(t) ? s + w : s), 0) }))
  scored.sort((a, b) => b.s - a.s || a.i - b.i)
  const kept = new Set([...scored.filter((x) => COMMON_ATTRIBUTE.test(x.n)), ...scored.filter((x) => !COMMON_ATTRIBUTE.test(x.n))].slice(0, limit))
  return scored.filter((x) => kept.has(x)).map((x) => x.n)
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

/** One read of the metric names holding a word ('' is every name), as a source gives it. */
export type ReadNames = (word: string) => Promise<{ names: string[]; truncated?: boolean; failed?: string; missing?: boolean; info?: MetricInfo[]; namespaces?: string[] }>

export interface FoundNames {
  names: string[]
  // the store may hold names that are not in the list
  cut: boolean
  // why a read failed, also when another one gave names
  failed?: string
  // the cluster has no metric store
  missing?: boolean
  // the type, help and unit of the names in the list the store told them of
  info?: MetricInfo[]
  // the namespaces the names were read in, for a person who reads only those
  namespaces?: string[]
  // the words the store was asked for
  words: string[]
}

// the most reads of names one question makes, the read of every name included
const NAME_READS_MAX = 5

// the question without the namespace and cluster names it holds as whole words, so no part of one is searched for
function withoutNames(question: string, names: string[]): { text: string; held: string[] } {
  let text = question.toLowerCase()
  const held: string[] = []
  // the plain search first: a cluster may hold thousands of names, and few are in a question
  for (const name of names.filter((n) => n && text.includes(n.toLowerCase())).sort((a, b) => b.length - a.length)) {
    const escaped = name.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const next = text.replace(new RegExp(`(?<![a-z0-9_.-])${escaped}(?![a-z0-9_-]|\\.[a-z0-9])`, 'g'), ' ')
    if (next !== text) held.push(name.toLowerCase())
    text = next
  }
  return { text, held }
}

// the words a metric name is written of: what `_`, `:` and a capital after a small letter part
const partsOf = (name: string) => name.split(/[_:]|(?<=[a-z0-9])(?=[A-Z])/).map((p) => p.toLowerCase())
// a term is a word of metric names, not only letters inside one (`see` in `seen`); one of several words is looked for whole
const isWordOf = (term: string, parts: ReadonlySet<string>) => parts.has(term) || parts.has(`${term}s`) || parts.has(`${term}es`)
const namesWord = (term: string, name: string) => (term.includes('_') ? name.toLowerCase().includes(term) : isWordOf(term, new Set(partsOf(name))))

// one of each list in turn, so a cut takes no list's names out for another's
function inTurn(lists: string[][]): string[] {
  const out: string[] = []
  for (let i = 0; lists.some((l) => i < l.length); i++) for (const l of lists) if (i < l.length) out.push(l[i])
  return out
}

/**
 * The metric names for a question, in at most NAME_READS_MAX reads. Its words are read two at a time until two of them
 * are words of metric names (which words those are is asked of the store, never listed here); a namespace name the
 * person wrote is read after the other words. Every name is read when none was such a word, and then one broad word too
 * if it is all there is and that list came back cut. namespaces and clusters are the names those lists were read with,
 * never guessed. Made only for a press of an AI button.
 */
export async function findMetricNames(read: ReadNames, question: string, { namespaces = [], clusters = [], cached = null, limit = 200 }: { namespaces?: string[]; clusters?: string[]; cached?: CachedNames | null; limit?: number } = {}): Promise<FoundNames> {
  const { text, held } = withoutNames(question, [...namespaces, ...clusters])
  const terms = questionTerms(text)
  const spaces = new Set(namespaces.map((n) => n.toLowerCase()))
  // a namespace's name is searched whole (user-service as user_service), and words no name can hold are left out
  const named = held.filter((n) => spaces.has(n)).map((n) => n.replace(/[-.]/g, '_')).filter((n) => n.length >= 3 && !STOP.has(n) && !terms.includes(n))
  const own = [...terms.filter((t) => !BROAD.has(t)), ...named]
  // the names already held say which words are there without a read: all of them when the list is whole
  const known = cached?.names ?? []
  const vocabulary = new Set(known.flatMap(partsOf))
  const inCache = (w: string) => known.some((n) => n.toLowerCase().includes(w))
  const queue = cached?.complete ? own.filter(inCache) : [...own.filter((w) => isWordOf(w, vocabulary)), ...own.filter((w) => !isWordOf(w, vocabulary))]

  const words: string[] = []
  const lists: { real: boolean; names: string[] }[] = []
  const answers: Awaited<ReturnType<ReadNames>>[] = []
  let real = 0
  let dead = false
  while (real < 2 && !dead && words.length < queue.length) {
    // while no word was found, one read is kept for every name
    const room = NAME_READS_MAX - words.length - (real === 0 ? 1 : 0)
    const batch = queue.slice(words.length, words.length + Math.max(0, Math.min(2, room)))
    if (batch.length === 0) break
    const got = await Promise.all(batch.map(read))
    batch.forEach((word, i) => {
      const isReal = got[i].names.some((n) => namesWord(word, n))
      if (isReal) real++
      lists.push({ real: isReal, names: got[i].names })
    })
    words.push(...batch)
    answers.push(...got)
    dead = got.every((a) => a.missing || a.failed)
  }
  let found = inTurn([...lists.filter((l) => l.real), ...lists.filter((l) => !l.real)].map((l) => l.names))
  let whole = !!cached?.complete
  if (real === 0 && !dead && !cached?.complete) {
    const all = await read('')
    answers.push(all)
    found = [...found, ...all.names]
    whole = !all.truncated && !all.failed && !all.missing
    if (all.truncated && own.length === 0 && terms.length > 0) {
      words.push(terms[0])
      const broad = await read(terms[0])
      answers.push(broad)
      found = [...broad.names, ...found]
    }
  }
  const names = [...new Set([...found, ...known])]
  const picked = pickMetricNames([text, ...named].join(' '), names, limit)
  const told = new Map([...Object.values(cached?.info ?? {}), ...answers.flatMap((a) => a.info ?? [])].map((m) => [m.name, m]))
  const info = picked.flatMap((n) => told.get(n) ?? [])
  const failed = answers.find((a) => a.failed)?.failed
  const readIn = answers.find((a) => a.namespaces?.length)?.namespaces ?? cached?.namespaces
  return { ...(readIn ? { namespaces: readIn } : {}), names: picked, cut: !whole || names.length > limit, ...(failed ? { failed } : {}), ...(answers.some((a) => a.missing) ? { missing: true } : {}), ...(info.length ? { info } : {}), words }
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
