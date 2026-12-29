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
// words of grammar and of asking: no part of what is looked for
const STOP = new Set([
  'the', 'and', 'for', 'with', 'what', 'which', 'that', 'how', 'many', 'much', 'last', 'past', 'hour', 'hours', 'minute', 'minutes', 'day', 'days', 'week', 'weeks', 'month', 'months',
  'most', 'are', 'were', 'was', 'been', 'being', 'does', 'did', 'has', 'have', 'can', 'could', 'should', 'would', 'will', 'who', 'why', 'when', 'where',
  'this', 'these', 'those', 'there', 'their', 'its', 'our', 'your', 'per', 'each', 'every', 'all', 'any', 'some', 'only', 'than', 'more', 'less',
  'from', 'into', 'over', 'across', 'about', 'between', 'during', 'since', 'until', 'ago', 'now', 'right', 'also', 'not', 'without', 'except', 'exclude', 'excluding', 'besides',
  'show', 'give', 'tell', 'list', 'find', 'see', 'want', 'need', 'get', 'draw', 'plot', 'graph', 'chart', 'please', 'metric', 'metrics', 'pods', 'default',
])
// the kinds of object most metrics of a cluster are of: what is looked for only when no other word is, or joined to one
const OBJECTS = new Set(['pod', 'node', 'container'])
// words in most names of a cluster (its objects and the words of a computation): they rank a name low and are never the
// one word a read asks for
const BROAD = new Set([
  ...OBJECTS, 'cluster', 'namespace', 'kube', 'time', 'total', 'count', 'status', 'number',
  'rate', 'ratio', 'average', 'avg', 'sum', 'max', 'min', 'top', 'highest', 'lowest', 'percent', 'percentage', 'percentile',
])

/** The words of a question that can be a part of a metric name (lower case, at least 3 letters, a Korean word as its English one), in the order they are written. */
export function questionTerms(question: string): string[] {
  const found: [number, string][] = []
  const lower = question.toLowerCase()
  for (const [ko, en] of Object.entries(KOREAN_TERMS)) if (lower.includes(ko)) found.push([lower.indexOf(ko), en])
  for (const m of lower.matchAll(/[a-z][a-z0-9_]{2,}/g)) {
    const w = m[0]
    if (STOP.has(w)) continue
    const stem = w.endsWith('ies') && w.length > 4 ? `${w.slice(0, -3)}y` : w.length > 5 ? w.replace(/(ed|ing|(?<![si]|(?<!p)u)s)$/, '') : w.replace(/(?<![si]|(?<!p)u)s$/, '')
    if (!STOP.has(stem)) found.push([m.index, stem])
  }
  return [...new Set(found.sort((a, b) => a[0] - b[0]).map(([, t]) => t))]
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

// a word ending in a consonant and y is written -ies for many (policy, policies): without the y it is part of both
const eitherNumber = (word: string) => (word.length > 3 ? word.replace(/([b-df-hj-np-tv-z])y$/, '$1') : word)
const manyOf = (term: string) => (eitherNumber(term) === term ? '' : `${eitherNumber(term)}ies`)

// names taken one of each first word in turn, the words in the order their first names stand
function spreadByWord<T>(items: T[], name: (item: T) => string): T[] {
  const byWord = new Map<string, T[]>()
  for (const item of items) {
    const word = name(item).split(/[_:]/)[0]
    byWord.set(word, [...(byWord.get(word) ?? []), item])
  }
  return inTurn([...byWord.values()])
}

/**
 * At most `limit` names: those holding words of the question first, the one holding more (a specific word weighs ten broad
 * ones) before the one holding fewer. Of equal ones, a list that has to be cut takes each first word in turn, so one large
 * family does not fill it; else they keep the order given. `first` are the names of the namespace the question is of: they
 * stand before the others, whatever the question's words, a quarter of the list left for others that hold a word.
 * With `wordless`, the names it says hold no word fill the list up to `upTo` only, decided before the cut at `limit`.
 */
export function pickMetricNames(question: string, names: string[], limit = 200, first?: ReadonlySet<string>, wordless?: { holds: (name: string) => boolean; upTo: number }): string[] {
  const terms = questionTerms(question)
  const score = (n: string) => {
    const lower = n.toLowerCase()
    return terms.reduce((s, t) => (lower.includes(t) || (!!manyOf(t) && lower.includes(manyOf(t))) ? s + (BROAD.has(t) ? 1 : 10) : s), 0)
  }
  const scored = names.map((n) => ({ n, s: score(n) }))
  const ranked = [...new Set(scored.map((x) => x.s))].sort((a, b) => b - a).flatMap((s) => {
    const equal = scored.filter((x) => x.s === s)
    return names.length > limit ? spreadByWord(equal, (x) => x.n) : equal
  })
  let kept = ranked
  if (wordless) {
    const order = first?.size ? [...ranked.filter((x) => first.has(x.n)), ...ranked.filter((x) => !first.has(x.n))] : ranked
    const room = wordless.upTo - order.filter((x) => wordless.holds(x.n)).length
    // the namespace's own names keep thirty places however many others hold a word
    let used = 0
    const dropped = new Set(order.filter((x) => !wordless.holds(x.n) && used++ >= (first?.has(x.n) ? Math.max(room, 30) : room)).map((x) => x.n))
    kept = ranked.filter((x) => !dropped.has(x.n))
  }
  if (!first?.size) return kept.slice(0, limit).map((x) => x.n)
  const inside = kept.filter((x) => first.has(x.n))
  const outside = kept.filter((x) => !first.has(x.n))
  const held = Math.min(outside.filter((x) => x.s >= 10).length, Math.floor(limit / 4))
  return [...inside.slice(0, limit - held), ...outside].slice(0, limit).map((x) => x.n)
}

/** One read of the metric names holding a word ('' is every name), as a source gives it. */
export type ReadNames = (word: string, first?: string[]) => Promise<{ names: string[]; truncated?: boolean; failed?: string; missing?: boolean; info?: MetricInfo[]; namespaces?: string[]; inside?: number }>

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

// once a word of the question found names, the ones that hold no word fill the list up to this many only
const WORDLESS_FILL = 80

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

// Whether a name is written as where to look or what to leave out (`in shop`, `the shop namespace`, `shop에서`), and not
// as what the request is about (`shop memory`).
function saidAsPlace(question: string, name: string): boolean {
  const n = `(?<![a-z0-9_.-])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-z0-9_-]|\\.[a-z0-9])`
  const before = `\\b(?:in|from|on|inside|within|of|for|namespaces?|ns|excluding|exclude|except|without|besides|not)\\s+(?:the\\s+)?["']?${n}`
  const after = `${n}["']?\\s*(?:(?:namespace|ns)\\b|네임스페이스|에서|안의|안에|쪽|의|에|만|빼|제외|말고)`
  return new RegExp(`${before}|${after}`, 'i').test(question)
}

// Whether a name is written as what to leave out (`except shop`, `shop 말고`)
function leftOut(question: string, name: string): boolean {
  const n = `(?<![a-z0-9_.-])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-z0-9_-]|\\.[a-z0-9])`
  const before = `\\b(?:excluding|exclude|except|without|besides|not|other than)\\s+(?:(?:in|from|on|of|for)\\s+)?(?:the\\s+)?(?:(?:namespaces?|ns)\\s+)?["']?${n}`
  const after = `${n}["']?(?:은|는|을|를)?\\s*(?:(?:namespace|ns|네임스페이스)(?:은|는|을|를)?\\s*)?(?:빼고|뺀|빼|제외|말고)(?!먹)`
  return new RegExp(`${before}|${after}`, 'i').test(question)
}

/** The names, of those given, that the words hold as whole words (lower case). */
export const namesIn = (words: string, names: readonly string[]): string[] => withoutNames(words, [...names]).held

// the words a metric name is written of: what `_`, `:` and a capital after a small letter part
const partsOf = (name: string) => name.split(/[_:]|(?<=[a-z0-9])(?=[A-Z])/).map((p) => p.toLowerCase())
// a term is a word of metric names, not only letters inside one (`see` in `seen`); one of several words is looked for whole
const isWordOf = (term: string, parts: ReadonlySet<string>) => parts.has(term) || parts.has(`${term}s`) || parts.has(`${term}es`) || parts.has(manyOf(term))
const namesWord = (term: string, name: string) => (term.includes('_') ? name.toLowerCase().includes(term) : isWordOf(term, new Set(partsOf(name))))

// one of each list in turn, so a cut takes no list's names out for another's
function inTurn<T>(lists: T[][]): T[] {
  const out: T[] = []
  for (let i = 0; lists.some((l) => i < l.length); i++) for (const l of lists) if (i < l.length) out.push(l[i])
  return out
}

/**
 * The metric names for a question, in at most NAME_READS_MAX reads. The words of what is looked for are read two at a
 * time until two of them are words of metric names (which words those are is asked of the store, never listed here);
 * a namespace name written as a place is read after them unless the rest says enough; where their lists came back cut, two words joined are read too.
 * Every name is read when none was such a word, then the object asked of (pod, node, container) if that list came back cut. namespaces and clusters are the names those lists were read with,
 * never guessed. Made only for a press of an AI button. Where the question names a namespace (or one is `picked`) and the
 * list had to be cut, one more read asks for the names of that namespace's series, which then stand first.
 */
export async function findMetricNames(read: ReadNames, question: string, { namespaces = [], clusters = [], cached = null, limit = 200, picked: chosen = '' }: { namespaces?: string[]; clusters?: string[]; cached?: CachedNames | null; limit?: number; picked?: string } = {}): Promise<FoundNames> {
  const { text, held } = withoutNames(question, [...namespaces, ...clusters])
  const terms = questionTerms(text)
  const spaces = new Set(namespaces.map((n) => n.toLowerCase()))
  // a namespace's name is searched whole (user-service as user_service), and words no name can hold are left out. One
  // written as a place says where to look more than what for: it comes last, and only when more names may be needed
  const asName = (list: string[]) => list.map((n) => n.replace(/[-.]/g, '_')).filter((n) => n.length >= 3 && !STOP.has(n) && !terms.includes(n))
  // a namespace the words leave out is neither searched for nor put first
  const spacesHeld = held.filter((n) => spaces.has(n) && !leftOut(question, n))
  const about = asName(spacesHeld.filter((n) => !saidAsPlace(question, n)))
  const place = asName(spacesHeld.filter((n) => saidAsPlace(question, n)))
  const targets = terms.filter((t) => !BROAD.has(t))
  const object = terms.find((t) => OBJECTS.has(t))
  // the names already held say which words are there without a read: all of them when the list is whole
  const known = cached?.names ?? []
  const vocabulary = new Set(known.flatMap(partsOf))
  const inCache = (w: string) => known.some((n) => n.toLowerCase().includes(w))
  const inOrder = (list: string[]) => (cached?.complete ? list.filter(inCache) : [...list.filter((w) => isWordOf(w, vocabulary)), ...list.filter((w) => !isWordOf(w, vocabulary))])
  const queue = inOrder([...targets, ...about])
  // the namespace's own names stand first: every read of a list that may be cut asks for them
  const spaceNames = [...new Set([...(chosen ? [chosen] : []), ...spacesHeld])].filter((n) => !leftOut(question, n)).slice(0, 5)
  const wordFirst = spaceNames.length > 0 && !cached?.complete ? spaceNames : undefined
  const inside = new Set<string>()
  const readIn = async (word: string, first = wordFirst) => {
    const got = await read(word, first)
    for (const n of got.names.slice(0, got.inside ?? 0)) inside.add(n)
    return got
  }

  const words: string[] = []
  const lists: { real: boolean; names: string[] }[] = []
  const answers: Awaited<ReturnType<ReadNames>>[] = []
  // the words whose names the store cut
  const cutWords = new Set<string>()
  let real = 0
  let dead = false
  const readWords = async (batch: string[]) => {
    const got = await Promise.all(batch.map((w) => readIn(eitherNumber(w))))
    batch.forEach((word, i) => {
      const isReal = got[i].names.some((n) => namesWord(word, n))
      if (isReal) real++
      if (got[i].truncated) cutWords.add(word)
      lists.push({ real: isReal, names: got[i].names })
    })
    words.push(...batch)
    answers.push(...got)
    dead = got.every((a) => a.missing || a.failed)
  }
  // while no word was found, one read is kept for every name
  const room = () => NAME_READS_MAX - words.length - (real === 0 ? 1 : 0)
  for (let next = 0; real < 2 && !dead && next < queue.length; ) {
    const batch = queue.slice(next, next + Math.max(0, Math.min(2, room())))
    if (batch.length === 0) break
    next += batch.length
    await readWords(batch)
  }
  // a place is left out only when the rest says enough: two words or more, none of whose lists was cut
  if (real === 0 || (real < 2 && (targets.length < 2 || cutWords.size > 0))) {
    const batch = inOrder(place).slice(0, Math.max(0, Math.min(2, room())))
    if (batch.length > 0 && !dead) await readWords(batch)
  }
  let found = inTurn([...lists.filter((l) => l.real), ...lists.filter((l) => !l.real)].map((l) => l.names))
  let whole = !!cached?.complete
  // the names of a cut list stop before most of a big cluster's: two words of the request joined, as metric names are
  // written (the object first: node_cpu, container_memory), read the ones meant in one more read
  const [first, second] = object ? [object, targets[0]] : targets
  if (second && !dead && !cached?.complete && (cutWords.has(second) && (first === object || cutWords.has(first))) && room() > 0) {
    const joined = `${first}_${second}`
    words.push(joined)
    const got = await readIn(eitherNumber(joined))
    answers.push(got)
    found = [...got.names, ...found]
  }
  // whether one of the reads below already asked for the namespace with no word
  let spaceRead = false
  if (real === 0 && !dead && !cached?.complete) {
    // the read of every name takes a few of each first word, the namespace's own first when there is one
    const all = await readIn('', spaceNames)
    spaceRead = spaceNames.length > 0
    answers.push(all)
    found = [...found, ...all.names]
    whole = !all.truncated && !all.failed && !all.missing
    const broad = object ?? (queue.length === 0 ? terms[0] : undefined)
    if (all.truncated && broad && !words.includes(broad) && words.length + 1 < NAME_READS_MAX) {
      words.push(broad)
      const got = await readIn(eitherNumber(broad))
      answers.push(got)
      found = [...got.names, ...found]
    }
  }
  let names = [...new Set([...found, ...known])]
  // only a list that is not the whole one can leave a name of the namespace out
  if (!spaceRead && spaceNames.length > 0 && !dead && (!whole || names.length > limit)) {
    const got = await readIn('', spaceNames)
    answers.push(got)
    names = [...new Set([...names, ...got.names])]
  }
  const asked = [text, ...about, ...place].join(' ')
  const sought = questionTerms(asked).filter((t) => !BROAD.has(t))
  const holds = (n: string) => sought.some((t) => n.toLowerCase().includes(eitherNumber(t)))
  // a whole list that fits is given as it is
  const picked = pickMetricNames(asked, names, limit, inside, real > 0 && !(whole && names.length <= limit) ? { holds, upTo: WORDLESS_FILL } : undefined)
  const told = new Map([...Object.values(cached?.info ?? {}), ...answers.flatMap((a) => a.info ?? [])].map((m) => [m.name, m]))
  const info = picked.flatMap((n) => told.get(n) ?? [])
  const failed = answers.find((a) => a.failed)?.failed
  const readWithin = answers.find((a) => a.namespaces?.length)?.namespaces ?? cached?.namespaces
  return { ...(readWithin ? { namespaces: readWithin } : {}), names: picked, cut: !whole || picked.length < names.length, ...(failed ? { failed } : {}), ...(answers.some((a) => a.missing) ? { missing: true } : {}), ...(info.length ? { info } : {}), words }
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
