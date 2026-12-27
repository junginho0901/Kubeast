import { client } from '@/services/api/client'
import { workloadsApi } from '@/services/api/workloads'
import { prometheusNotAnswering } from '@/hooks/usePrometheusQuery'
import { failureText } from '@/utils/failureText'
import { dashboardsApi } from '../api'
import type { DashboardEnvelope, DashboardList } from '../model'
import { enginePages, readEngineRules, type EnginePage } from './engineRules'
import type { PanelFacts, RuleFacts, Workload } from './model'

// What opening the coverage map reads. Outside the dashboards' own store it is two reads and no more: the cluster's
// Deployments (k8s-service's cached list) and its alerting rules (one /prometheus/rules; with alerting.mode c the engine's
// rules too, a page per 200). Nothing is read on a timer, and
// a screen that is not open reads nothing. The dashboards come from the store: one list page and at most DASHBOARDS_MAX
// documents, four at a time; past that the map says it read the newest ones only.

export const DASHBOARDS_MAX = 60
const PARALLEL = 4

export interface RulesAnswer {
  available?: boolean
  shared?: boolean
  unlabelled?: number
  rules?: { name: string; type: string; query: string; labels?: Record<string, string>; hidden?: boolean }[]
}

/**
 * Why the alerting rules were not read, in the words the console's other screens use: a refusal (403), a store that did not
 * answer (no answer, or the server's 5xx with its reason; `prometheusNotAnswering`'s rule), no store found for the cluster
 * (`available: false`), or another failure; `reason` is the server's own (`failureText`), `status` the answer's when it came.
 */
export interface RulesWhy {
  kind: 'refused' | 'notAnswering' | 'noStore' | 'failed'
  reason: string
  status?: number
}

export function rulesWhyOf(err: unknown): RulesWhy {
  const status = (err as { response?: { status?: unknown } } | null | undefined)?.response?.status
  const reason = failureText(err)
  const code = typeof status === 'number' ? { status } : {}
  if (status === 403) return { kind: 'refused', reason, ...code }
  return { kind: prometheusNotAnswering(err) !== null ? 'notAnswering' : 'failed', reason, ...code }
}

export interface CoverageReads {
  list: (signal?: AbortSignal) => Promise<DashboardList>
  get: (id: string) => Promise<DashboardEnvelope>
  deployments: () => Promise<{ namespace: string; name: string }[]>
  rules: (signal?: AbortSignal) => Promise<RulesAnswer>
  // set with alerting.mode c
  engineRules?: EnginePage
}

export const liveReads = (cluster: string, engine = false): CoverageReads => ({
  ...(engine ? { engineRules: enginePages(cluster) } : {}),
  list: (signal) => dashboardsApi.list({}, signal),
  get: (id) => dashboardsApi.get(id),
  deployments: () => workloadsApi.getAllDeployments(false),
  rules: async (signal) => {
    const { data } = await client.get<RulesAnswer>('/cluster/prometheus/rules', { params: { cluster, type: 'alert' }, signal, listStatus: false })
    return data
  },
})

export interface CoverageData {
  workloads: Workload[]
  panels: PanelFacts[]
  rules: RuleFacts[]
  rulesRead: boolean
  // why they were not read (null when they were, or when none were asked for)
  rulesWhy?: RulesWhy | null
  // false when none were asked for (the cluster has no Prometheus): then there are no rules and "could not be read" is wrong
  rulesAsked: boolean
  // the list of dashboards could not be read (no read grant, a failure): no panel is known
  listRead: boolean
  // the rules may cover other clusters than this one (a store shared by several)
  rulesShared: boolean
  // rules of a shared store whose definitions were not answered: a cell no panel draws cannot be called a gap
  rulesUnlabelled?: number
  // the dashboards read, and whether newer-than-the-cap ones were left out
  dashboardsRead: number
  dashboardsLeftOut: boolean
  // documents that could not be read
  dashboardsFailed: number
}

async function inBatches<T, R>(items: T[], run: (x: T) => Promise<R>): Promise<PromiseSettledResult<R>[]> {
  const out: PromiseSettledResult<R>[] = []
  for (let i = 0; i < items.length; i += PARALLEL) out.push(...(await Promise.allSettled(items.slice(i, i + PARALLEL).map(run))))
  return out
}

export function factsOf(env: DashboardEnvelope, id: string): PanelFacts[] {
  const d = env.dashboard
  return Object.entries(d.spec.panels ?? {}).map(([panel, p]) => ({
    dashboardId: id,
    dashboardTitle: d.metadata.title || d.metadata.name,
    panel,
    title: p.title ?? '',
    kind: p.kind,
    queries: (p.queries ?? []).filter((q) => !q.hide && (q.expr ?? '').trim() !== '').map((q) => ({ store: q.store ?? '', expr: q.expr ?? '' })),
  }))
}

/**
 * Reads what the map is made of. The Deployments must come (without them there is no table); the rules and the dashboards
 * may fail without ending it: a failed rules read leaves the cells no panel draws as unknown, and a dashboard that could
 * not be read is counted.
 */
export async function readCoverage(cluster: string, reads: CoverageReads, signal?: AbortSignal, withRules = true): Promise<CoverageData> {
  const [deployments, list, rules, engine] = await Promise.allSettled([
    reads.deployments(),
    reads.list(signal),
    withRules ? reads.rules(signal) : Promise.reject(new Error('rules not asked')),
    withRules && reads.engineRules ? readEngineRules(reads.engineRules, signal) : Promise.resolve([]),
  ])
  if (deployments.status === 'rejected') throw deployments.reason
  const workloads = deployments.value.map((d) => ({ namespace: d.namespace, name: d.name }))
  const mine = list.status === 'fulfilled' ? list.value.items.filter((x) => x.scope.cluster === cluster || x.scope.cluster === '*') : []
  const chosen = mine.slice(0, DASHBOARDS_MAX)
  const docs = await inBatches(chosen, (x) => reads.get(x.id))
  const panels: PanelFacts[] = []
  let failed = 0
  docs.forEach((r, i) => {
    if (r.status === 'fulfilled') panels.push(...factsOf(r.value, chosen[i].id))
    else failed++
  })
  const answer = rules.status === 'fulfilled' && rules.value.available !== false ? rules.value : null
  return {
    workloads,
    panels,
    rules: [
      ...(answer?.rules ?? []).filter((r) => r.type === 'alerting' && !r.hidden).map((r) => ({ name: r.name, query: r.query, labels: r.labels ?? {} })),
      ...(engine.status === 'fulfilled' ? engine.value.map((r) => ({ name: r.name, query: r.expr, labels: r.labels ?? {} })) : []),
    ],
    rulesRead: answer !== null && engine.status === 'fulfilled',
    rulesWhy: !withRules || (answer !== null && engine.status === 'fulfilled') ? null
      : engine.status === 'rejected' ? rulesWhyOf(engine.reason)
      : rules.status === 'rejected' ? rulesWhyOf(rules.reason) : { kind: 'noStore', reason: '' },
    rulesAsked: withRules,
    listRead: list.status === 'fulfilled',
    rulesShared: answer?.shared === true,
    rulesUnlabelled: answer?.unlabelled ?? 0,
    dashboardsRead: chosen.length - docs.filter((r) => r.status === 'rejected').length,
    dashboardsLeftOut: mine.length > DASHBOARDS_MAX || (list.status === 'fulfilled' && list.value.more),
    dashboardsFailed: failed,
  }
}
