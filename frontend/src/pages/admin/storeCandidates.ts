import { client } from '@/services/api/client'
import { onSessionChange } from '@/services/auth'
import type { ServiceInfo } from '@/services/api/types'
import { LOG_STORE_SERVICE_RE } from './logStoreService'

// "Find in the cluster" on the stores dialog: the Services a log or trace store runs as, picked from the one read of the
// cluster's Services (the person's own, nothing is connected to) by the name and the port, and the name a Service the
// stores already hold has. The screen offers them; saving is the person's.

export type CandidateKind = 'loki' | 'victorialogs' | 'tempo' | 'jaeger' | 'victoriatraces'

export interface Candidate {
  kind: CandidateKind
  // namespace/name:port, the form the store's Service field takes
  service: string
  // already among the cluster's stores
  registered: boolean
}

export const MAX_CANDIDATES = 10

/** The signals a store may be looked for in the cluster for. */
export const FINDER_SIGNALS = ['logs', 'traces']

interface Rule {
  kind: CandidateKind
  // a name that holds one of these is of the kind; all of `also` must be in it too
  words: string[]
  also?: string[]
  ports: number[]
  // the port a gateway answers on, taken only by a name holding "gateway"
  gatewayPort?: number
  // names that come first, in this order, before the rest
  order: string[]
}

const RULES: Record<'logs' | 'traces', Rule[]> = {
  logs: [
    { kind: 'loki', words: ['loki'], ports: [3100], gatewayPort: 80, order: ['gateway', 'query-frontend', 'read'] },
    { kind: 'victorialogs', words: ['victoria-logs', 'vlsingle', 'vlselect'], ports: [9428, 9471], order: ['vlselect', 'single'] },
  ],
  traces: [
    { kind: 'tempo', words: ['tempo'], ports: [3200], gatewayPort: 80, order: ['gateway', 'query-frontend'] },
    { kind: 'jaeger', words: ['jaeger'], also: ['query'], ports: [16686], order: [] },
    { kind: 'victoriatraces', words: ['victoria-traces', 'vtsingle', 'vtselect'], ports: [10428, 10471], order: ['vtselect', 'single'] },
  ],
}

const LEFT_OUT = ['headless', 'memberlist', 'canary', 'ingester', 'compactor', 'distributor', 'agent']

const nameText = (s: ServiceInfo): string => `${(s.selector?.['app.kubernetes.io/name'] ?? '').toLowerCase()} ${s.name.toLowerCase()}`

/** The Services of the cluster a store of this signal (logs or traces) may run as, by kind in the order of the table and the likelier first within a kind, at most MAX_CANDIDATES; an unknown signal has none. A Service the stores hold (as namespace/name:port) is marked registered. */
export function candidatesOf(signal: string, services: readonly ServiceInfo[], registered: readonly string[] = []): Candidate[] {
  const rules = signal === 'logs' || signal === 'traces' ? RULES[signal] : []
  const held = new Set(registered.map((r) => r.trim().replace(/^[a-z]+\+/, '').replace(/\/(https:)/, '/').replace(/(:\d+)\/.*$/, '$1')))
  const found: Array<{ c: Candidate; kind: number; rank: number; at: number }> = []
  services.forEach((s, at) => {
    const text = nameText(s)
    if (s.cluster_ip === 'None' || LEFT_OUT.some((w) => s.name.toLowerCase().includes(w))) return
    for (const [kind, rule] of rules.entries()) {
      if (!rule.words.some((w) => text.includes(w)) || !(rule.also ?? []).every((w) => text.includes(w))) continue
      const gateway = text.includes('gateway')
      const port = s.ports.find((p) => rule.ports.includes(p.port)) ?? (gateway && rule.gatewayPort ? s.ports.find((p) => p.port === rule.gatewayPort) : undefined)
      if (!port) continue
      const service = `${s.namespace}/${s.name}:${port.port}`
      if (!LOG_STORE_SERVICE_RE.test(service)) continue
      const first = rule.order.findIndex((w) => s.name.toLowerCase().includes(w))
      found.push({ c: { kind: rule.kind, service, registered: held.has(service) }, kind, rank: first < 0 ? rule.order.length : first, at })
      return
    }
  })
  return found.sort((a, b) => a.kind - b.kind || a.rank - b.rank || a.at - b.at).slice(0, MAX_CANDIDATES).map((f) => f.c)
}

const KEEP_MS = 60_000
const kept = new Map<string, { at: number; services: ServiceInfo[] }>()
onSessionChange(() => kept.clear())

/** The one read the window makes: the cluster's Services as the person, kept for a minute (a press that asks again, `fresh`, reads again), ended with the window (signal). The cluster is named in the call, whatever the console has selected. A refusal comes out as the error the client gives, for the screen to say. */
export async function readServices(cluster: string, o: { signal?: AbortSignal; now?: number; fresh?: boolean } = {}): Promise<ServiceInfo[]> {
  const now = o.now ?? Date.now()
  const hit = kept.get(cluster)
  // fresh: the person pressed again, which asks the cluster again (a store installed a moment ago is found)
  if (!o.fresh && hit && now - hit.at < KEEP_MS) return hit.services
  const { data } = await client.get('/cluster/services/all', { params: { cluster }, signal: o.signal, listStatus: false })
  kept.set(cluster, { at: now, services: data })
  return data
}

/** Forgets what was read (a test, or a sign-in of another person). */
export const forgetServices = (): void => kept.clear()
