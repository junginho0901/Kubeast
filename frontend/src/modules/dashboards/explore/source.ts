// Where Explore's suggestions come from: the language's words (completion.ts) and the store's names and values, read
// through the same routes as the panels and the variables (api.ts QUERY_BASE: the module's query routes as the person,
// which refuse a grant limited to namespaces or, with the query pool's namespaceScope, hold it to its namespaces). What
// is sent is only ever a name: the metric name the selector starts with, a label name, the letters of a word — each
// checked against Prometheus's name rules first — never a selector the person wrote.

import i18n from 'i18next'
import type { Levels } from '../ai/levelFit'
import { queryApi, traceApi, type MetricInfo } from '../api'
import { dashboardQueries, labelRange } from '../queries'
import { LOGSQL_FIELD_NAME } from '../logsql'
import { NO_STORE_DETAIL } from '../noStore'
import { LABEL_NAME, METRIC_NAME, languageWords, rank, type CompletionContext, type QueryStore, type Suggestion, seriesSelector } from './completion'

export interface SuggestAnswer {
  items: Suggestion[]
  // the store's names could not be read: why (the language's words are still given)
  failed?: string
  // the store has more names than it gave
  truncated?: boolean
}

// The trace store's attribute names and values, for the TraceQL builder's lists: read when a list is opened, kept a minute.
export interface NameAnswer {
  names: string[]
  failed?: string
  truncated?: boolean
  // the cluster has no such store (not a failed read)
  missing?: boolean
  // the list is the store's own fixed one (Jaeger's), not what its spans hold
  fixed?: boolean
  // the type, help and unit of the metric names the store told them of
  info?: MetricInfo[]
}

export interface TraceNames {
  tagNames(scope: 'span' | 'resource'): Promise<NameAnswer>
  tagValues(tag: string): Promise<NameAnswer>
}

export interface CompletionSource {
  suggest(ctx: CompletionContext): Promise<SuggestAnswer>
  // what the history of the query box is kept under: the cluster and the store's name (a test's source may leave it out)
  scope?: { cluster: string; source: string }
  // the range is longer than a metric store's label reads go back (7 days), so their names and values are of its last 7 days
  labelsOfLastWeek?: boolean
  // only a trace-store source has it
  traceNames?: TraceNames
  // the metric names the cache already holds for this cluster and store (every word read so far), none when nothing was read; it never reads
  cachedMetrics?: () => CachedNames | null
  // the names a log or trace store holds, for the AI help: a log store's labels or fields, a trace store's resource. and span. attributes
  attributeNames?: () => Promise<string[]>
  // the same read with what it lacks said: a part that failed beside the names that were read, and a list the store cut
  attributeRead?: () => Promise<NameAnswer>
  // the label names on the series of these metrics, of every series when none is given; only on a metric source
  seriesLabels?: (metric: string | readonly string[]) => Promise<NameAnswer>
  // the levels of the newest log lines of the range: of every line, or of one query's selector; only on a log source
  levels?: (query?: string) => Promise<Levels | undefined>
  // every metric name the read of one word gave (suggest shows only the best fifty), only on a metric source
  metricNames?: (word: string, first?: string[]) => Promise<NameAnswer>
}

/** The names the cache holds, and whether they are the cluster's whole list: the read of every name (no word) came back uncut. */
export interface CachedNames {
  names: string[]
  complete: boolean
  // the type, help and unit the store told, for the names it told any of
  info?: MetricInfo[]
  // the namespaces the names were read in, for a person who reads only those
  namespaces?: string[]
}

/** The metric names of the cache's kept name reads (`['dashboards','explore','metrics',cluster,source,word,'kept']` entries, as a query client lists them): every name once, none when no read has answered. */
export function metricNamesOfCache(entries: ReadonlyArray<readonly [unknown, unknown]>): CachedNames | null {
  const seen = new Set<string>()
  let any = false
  let complete = false
  const info = new Map<string, MetricInfo>()
  let namespaces: string[] | undefined
  for (const [key, data] of entries) {
    const value = (data as { value?: { available?: boolean; metrics?: (MetricInfo | string)[]; truncated?: boolean; warnings?: string[]; namespaces?: string[] } } | undefined)?.value
    if (!value || value.available === false || !Array.isArray(value.metrics)) continue
    any = true
    if (value.namespaces?.length) namespaces = value.namespaces
    if (Array.isArray(key) && key[key.length - 2] === '' && !value.truncated && !value.warnings?.length) complete = true
    for (const m of value.metrics) {
      seen.add(typeof m === 'string' ? m : m.name)
      if (typeof m !== 'string' && (m.type || m.help || m.unit)) info.set(m.name, m)
    }
  }
  return any ? { names: [...seen], complete, ...(info.size ? { info: [...info.values()] } : {}), ...(namespaces ? { namespaces } : {}) } : null
}

// A read kept for a while (the query client's fetchQuery in the page, the read itself in a test).
export type CachedRead = <T>(key: unknown[], read: () => Promise<T>) => Promise<T>

export interface SourceOptions {
  store: QueryStore
  cluster: string
  // the store's name; unset or empty is the cluster's default store (part of every key, so two stores never share a name list)
  source?: string
  fromMs: number
  toMs: number
  // the one namespace a log read is made for: the log names are then read through that namespace's route
  namespace?: string
  read: CachedRead
  // the cache's kept entries of this cluster's and store's metric name reads, listed without reading
  peek?: () => ReadonlyArray<readonly [unknown, unknown]>
}

// The most names a metric name read asks for (k8s-service's most).
export const METRIC_NAMES_MAX = 200

function reason(err: unknown): string {
  const e = err as { response?: { data?: { detail?: unknown } }; message?: string }
  const detail = e?.response?.data?.detail
  return typeof detail === 'string' && detail.trim() ? detail.trim() : e?.message || String(err)
}

// why a store's names were not read, and whether that is for there being no such store
function unread(err: unknown): { failed: string; missing?: true } {
  const failed = reason(err)
  return NO_STORE_DETAIL.test(failed) ? { failed, missing: true } : { failed }
}

const nameOf = (m: MetricInfo | string) => (typeof m === 'string' ? { name: m } : m)

export function completionSource({ store, cluster, source = '', fromMs, toMs, namespace, read, peek }: SourceOptions): CompletionSource {
  // decided as the source is made: one that was live then stays "back from now" while the screen is open
  const range = labelRange(fromMs, toMs)
  const rangeKey = Object.values(range).join('-')
  // the trace store's attribute route takes at most a day (its range limit), whatever range the screen shows: the last
  // day of it, up to now for a live range and at the range's own end for a past one
  const traceWindow = 'since' in range
    ? { since: `${Math.min(86_400, Math.max(60, Math.round((toMs - fromMs) / 1000)))}s` }
    : { start: new Date(Math.max(fromMs, toMs - 86_400_000)).toISOString(), end: new Date(toMs).toISOString() }
  const traceKey = Object.values(traceWindow).join('-')

  // a read kept for the cache's minute whether it answered or failed, so a person typing on does not ask again of a store that refused
  async function keep<T>(key: unknown[], task: () => Promise<T>): Promise<T> {
    // its own keys (one part more, `kept`): the answer is stored as `{ value }` or `{ failed }`, which the builder's reads of the same names do not share
    const kept = await read([...key, 'kept'], async (): Promise<{ value: T } | { failed: string }> => {
      try {
        return { value: await task() }
      } catch (err) {
        return { failed: reason(err) }
      }
    })
    if ('failed' in kept) throw new Error(kept.failed)
    return kept.value
  }
  const start = new Date(fromMs).toISOString()
  const end = new Date(toMs).toISOString()
  // the metric names read for each word, so a longer word is filtered from a shorter one's whole answer
  // the line count of each value of a log label, where the store's answer gave one for every value (VictoriaLogs)
  const lineCounts = new Map<string, Map<string, number>>()
  // the label (and metric) whose list of values the store cut
  const cutValues = new Set<string>()
  const cutOf = (label: string, metric: string | undefined, answer: { truncated?: boolean; warnings?: string[] }) => {
    const key = `${label}\n${metric ?? ''}`
    if (answer.truncated || answer.warnings?.length) cutValues.add(key)
    else cutValues.delete(key)
  }
  const metricNames = new Map<string, { names: MetricInfo[]; truncated: boolean; missing?: boolean; namespaces?: string[] }>()

  async function metrics(prefix: string) {
    const pattern = prefix.toLowerCase()
    for (let k = pattern.length; k >= 0; k--) {
      const known = metricNames.get(pattern.slice(0, k))
      if (known && (!known.truncated || k === pattern.length)) {
        return { names: known.names.filter((n) => n.name.toLowerCase().includes(pattern)), truncated: known.truncated && k === pattern.length, missing: known.missing, namespaces: known.namespaces }
      }
    }
    const answer = await keep(['dashboards', 'explore', 'metrics', cluster, source, pattern], () => dashboardQueries.run(() => (source ? queryApi.metrics(cluster, pattern, undefined, METRIC_NAMES_MAX, source) : queryApi.metrics(cluster, pattern, undefined, METRIC_NAMES_MAX))))
    const names = answer.available === false ? [] : (answer.metrics ?? []).map(nameOf)
    // a store that answered with a part of its data left names out too
    const truncated = !!answer.truncated || !!answer.warnings?.length
    const missing = answer.available === false
    const namespaces = answer.namespaces
    metricNames.set(pattern, { names, truncated, missing, namespaces })
    return { names, truncated, missing, namespaces }
  }

  // the names with those of the namespaces' series first; `inside` is how many of the first ones those are
  async function metricsOfFirst(word: string, first: string[]) {
    const known = first.length === 0 && word === '' ? metricNames.get('') : undefined
    if (known && !known.truncated) return { ...known, inside: 0 }
    // kept beside the other name reads, so these names are among the cache's
    const answer = await keep(['dashboards', 'explore', 'metrics', cluster, source, 'first', first.join(','), word], () => dashboardQueries.run(() => queryApi.metrics(cluster, word, undefined, METRIC_NAMES_MAX, source || undefined, first)))
    const names = answer.available === false ? [] : (answer.metrics ?? []).map(nameOf)
    return { names, truncated: !!answer.truncated || !!answer.warnings?.length, missing: answer.available === false, namespaces: answer.namespaces, inside: answer.namespace_names ?? 0 }
  }

  async function labelNames(metric?: string): Promise<string[]> {
    if (store === 'loki' || store === 'victorialogs') {
      const answer = await keep(['dashboards', 'explore', 'logLabels', cluster, source, '', start, end, namespace ?? ''], () => dashboardQueries.run(() => queryApi.logLabels(cluster, { start, end, namespace, source: source || undefined })))
      return answer.values ?? []
    }
    const selector = metric && METRIC_NAME.test(metric) ? metric : undefined
    const answer = await keep(['dashboards', 'explore', 'labels', cluster, source, selector ?? '', rangeKey], () => dashboardQueries.run(() => queryApi.labels(cluster, { selector, ...range, source: source || undefined })))
    return answer.names ?? []
  }

  async function labelValues(label: string, metric?: string): Promise<string[]> {
    if (!(store === 'victorialogs' ? LOGSQL_FIELD_NAME : LABEL_NAME).test(label)) return []
    if (store === 'loki' || store === 'victorialogs') {
      const answer = await keep(['dashboards', 'explore', 'logLabels', cluster, source, label, start, end, namespace ?? ''], () => dashboardQueries.run(() => queryApi.logLabels(cluster, { label, start, end, namespace, source: source || undefined })))
      cutOf(label, metric, answer)
      const counts = answer.counts
      if (counts && answer.values && counts.length === answer.values.length) lineCounts.set(label, new Map(answer.values.map((v, i) => [v, counts[i]])))
      else lineCounts.delete(label)
      return answer.values ?? []
    }
    const selector = metric && METRIC_NAME.test(metric) ? metric : undefined
    const answer = await keep(['dashboards', 'explore', 'labelValues', cluster, source, label, selector ?? '', rangeKey], () => dashboardQueries.run(() => queryApi.labels(cluster, { label, selector, ...range, source: source || undefined })))
    cutOf(label, metric, answer)
    return answer.values ?? []
  }

  const traceNames: TraceNames | undefined = store === 'tempo'
    ? {
        async tagNames(scope) {
          try {
            const answer = await keep(['dashboards', 'explore', 'traceTagNames', cluster, source, scope, traceKey, namespace ?? ''], () => dashboardQueries.run(() => traceApi.tags(cluster, { scope, fixed: true, ...traceWindow, namespace, source: source || undefined })))
            return { names: answer.scopes?.[scope] ?? [], truncated: answer.truncated, ...(answer.fixed_list ? { fixed: true } : {}) }
          } catch (err) {
            return { names: [], ...unread(err) }
          }
        },
        async tagValues(tag) {
          if (!/^(?:resource\.|span\.)?[A-Za-z_][A-Za-z0-9_.-]*$/.test(tag)) return { names: [] }
          try {
            const answer = await keep(['dashboards', 'explore', 'traceTagValues', cluster, source, tag, traceKey, namespace ?? ''], () => dashboardQueries.run(() => traceApi.tags(cluster, { tag, ...traceWindow, namespace, source: source || undefined })))
            return { names: answer.values ?? [], truncated: answer.truncated }
          } catch (err) {
            return { names: [], failed: reason(err) }
          }
        },
      }
    : undefined

  async function attributeRead(): Promise<NameAnswer> {
    if (traceNames) {
      const scoped = await Promise.all((['resource', 'span'] as const).map(async (scope) => {
        const answer = await traceNames.tagNames(scope)
        return { ...answer, names: answer.names.map((n) => `${scope}.${n}`) }
      }))
      const fixed = scoped.some((s) => s.fixed)
      // a fixed list is not every attribute the spans hold
      return { names: scoped.flatMap((s) => s.names), failed: scoped.find((s) => s.failed)?.failed, truncated: fixed || scoped.some((s) => s.truncated), ...(fixed ? { fixed } : {}), ...(scoped.some((s) => s.missing) ? { missing: true } : {}) }
    }
    try {
      const answer = await keep(['dashboards', 'explore', 'logLabels', cluster, source, '', start, end, namespace ?? ''], () => dashboardQueries.run(() => queryApi.logLabels(cluster, { start, end, namespace, source: source || undefined })))
      // a store that answers without some of its nodes gives a part of the names
      return { names: answer.values ?? [], truncated: !!answer.truncated || !!answer.warnings?.length }
    } catch (err) {
      return { names: [], ...unread(err), truncated: false }
    }
  }

  async function seriesLabels(metric: string | readonly string[]): Promise<NameAnswer> {
    const selector = seriesSelector(metric)
    try {
      const answer = await keep(['dashboards', 'explore', 'labels', cluster, source, selector ?? '', rangeKey], () => dashboardQueries.run(() => queryApi.labels(cluster, { selector, ...range, source: source || undefined })))
      return { names: answer.names ?? [], truncated: !!answer.truncated || !!answer.warnings?.length, ...(answer.available === false ? { missing: true } : {}) }
    } catch (err) {
      return { names: [], ...unread(err), truncated: false }
    }
  }

  return {
    scope: { cluster, source },
    labelsOfLastWeek: store === 'prometheus' && toMs - fromMs > 7 * 86_400_000,
    traceNames,
    attributeRead: store === 'prometheus' ? undefined : attributeRead,
    seriesLabels: store === 'prometheus' ? seriesLabels : undefined,
    attributeNames: store === 'prometheus' ? undefined : async () => {
      const { names, failed } = await attributeRead()
      if (failed && names.length === 0) throw new Error(failed)
      return names
    },
    metricNames: store !== 'prometheus' ? undefined : async (word, first) => {
      try {
        const answer = first ? await metricsOfFirst(word, first) : await metrics(word)
        const info = answer.names.filter((n) => n.type || n.help || n.unit)
        return { names: answer.names.map((n) => n.name), truncated: answer.truncated, ...('inside' in answer && answer.inside ? { inside: answer.inside } : {}), ...(answer.missing ? { missing: true } : {}), ...(info.length ? { info } : {}), ...(answer.namespaces?.length ? { namespaces: answer.namespaces } : {}) }
      } catch (err) {
        return { names: [], truncated: false, failed: reason(err) }
      }
    },
    levels: store !== 'loki' && store !== 'victorialogs' ? undefined : async (query) => {
      const answer = await keep(['dashboards', 'explore', 'logLevels', cluster, source, query ?? '', start, end, namespace ?? ''], () => dashboardQueries.run(() => queryApi.logLabels(cluster, { start, end, namespace, source: source || undefined, levels: query === undefined ? 'true' : 'only', q: query })))
      return answer.levels
    },
    cachedMetrics: store === 'prometheus' && peek ? () => metricNamesOfCache(peek()) : undefined,
    async suggest(ctx) {
      const words = languageWords(store, ctx)
      try {
        switch (ctx.kind) {
          case 'metric': {
            if (store !== 'prometheus' || !/^[A-Za-z0-9_:]*$/.test(ctx.prefix)) return { items: rank(words, ctx.prefix) }
            const { names, truncated } = await metrics(ctx.prefix)
            const found = names.map((n): Suggestion => ({ kind: 'metric', label: n.name, insert: n.name, detail: n.types_differ ? i18n.t('dashboards.builder.typesDiffer') : n.type || undefined }))
            return { items: rank([...words, ...found], ctx.prefix), truncated }
          }
          case 'labelName':
          case 'grouping': {
            const names = await labelNames(ctx.kind === 'labelName' ? ctx.metric : undefined)
            return { items: rank(names.map((n) => ({ kind: 'label', label: n, insert: n })), ctx.prefix) }
          }
          case 'labelValue': {
            const values = await labelValues(ctx.label ?? '', ctx.metric)
            const counts = lineCounts.get(ctx.label ?? '')
            return { items: rank(values.map((v): Suggestion => ({ kind: 'value', label: v, insert: v, detail: counts?.has(v) ? String(counts.get(v)) : undefined })), ctx.prefix), ...(cutValues.has(`${ctx.label ?? ''}\n${ctx.metric ?? ''}`) ? { truncated: true } : {}) }
          }
          default:
            return { items: rank(words, ctx.prefix) }
        }
      } catch (err) {
        return { items: rank(words, ctx.prefix), failed: reason(err) }
      }
    },
  }
}
