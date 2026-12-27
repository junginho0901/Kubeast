// The metric rules of Kubeast's own alert engine (alerting.mode c): they alert as the cluster's Prometheus rules do, so
// "what watches this" reads them too. Event rules hold no query and are not listed.

import { alertEngineApi, type EngineRule, type Page } from '@/services/api/alertEngine'

const PAGE = 200
// past this many the rules count as not read, never as all of them
const PAGES_MAX = 5

export type EnginePage = (offset: number) => Promise<Page<EngineRule>>

export const enginePages = (cluster: string): EnginePage => (offset) => alertEngineApi.listRules(cluster, PAGE, offset)

export async function readEngineRules(read: EnginePage, signal?: AbortSignal): Promise<EngineRule[]> {
  const all: EngineRule[] = []
  for (let page = 0; page < PAGES_MAX; page++) {
    signal?.throwIfAborted()
    const { items, total } = await read(all.length)
    all.push(...items)
    if (all.length >= total || items.length === 0) return all.filter((r) => r.enabled && r.kind === 'metric')
  }
  throw new Error('too many alert engine rules to read')
}
