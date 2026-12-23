// The "Related panels" tab of the console's resource drawer (10-3): the panels that tell how the object the drawer is on
// is doing, drawn with the dashboards' own panel frame. The tab asks nothing until it is opened; each open reads the
// last hour once and a press on "Read again" reads it once more, nothing between.

import type { DrawerTabContext } from '@/modules/contract'
import { nodeQueries } from '@/utils/nodeMetrics'
import { promString } from '@/utils/promString'
import type { Panel } from '../model'
import { chipPermission } from '../panels/dataLinks'

export const RELATED_TAB_ID = 'relatedPanels'
// the span the tab reads, ending at the moment it was opened or read again
export const RELATED_RANGE_MS = 3_600_000
// the kinds the tab draws panels for
export const RELATED_KINDS = ['Pod', 'Node'] as const

export const isRelatedKind = (kind: string): boolean => (RELATED_KINDS as readonly string[]).includes(kind)

/**
 * Whether the drawer has the tab: the module's own read key, the key the object's drawer reads with, a metrics store the
 * cluster answered it has and, for a Node (its series carry no namespace), a grant that is not limited to namespaces.
 * An answer not in yet reads as no: the tab is never drawn on a guess.
 */
export function relatedShown(ctx: DrawerTabContext): boolean {
  if (!isRelatedKind(ctx.kind)) return false
  if (ctx.obs.metrics.state !== 'on') return false
  if (ctx.kind === 'Node' && ctx.obs.metrics.namespaceLimited) return false
  return ctx.can('resource.dashboard.read') && ctx.can(chipPermission(ctx.kind as 'Pod' | 'Node'))
}

/** The InternalIP and ExternalIP of a Node, as its row held them: node-exporter's `instance` is often <IP>:9100. */
export function nodeAddresses(rawJson: Record<string, unknown> | undefined): string[] {
  const status = rawJson?.status as { addresses?: unknown } | undefined
  if (!Array.isArray(status?.addresses)) return []
  return status.addresses.flatMap((a) => {
    const x = a as { type?: unknown; address?: unknown }
    return (x.type === 'InternalIP' || x.type === 'ExternalIP') && typeof x.address === 'string' && x.address ? [x.address] : []
  })
}

/** The addresses a node's describe answer holds (the Info tab's read, `addresses: [{type, address}]`). */
export function describedAddresses(describe: unknown): string[] {
  return nodeAddresses({ status: { addresses: (describe as { addresses?: unknown } | null | undefined)?.addresses } })
}

export interface RelatedPanel {
  // the catalog key of the title
  title: string
  panel: Panel
}

const series = (expr: string, unit: string, legend?: string): Panel => ({
  kind: 'timeseries',
  queries: [{ refId: 'A', store: 'prometheus', expr, ...(legend ? { legend } : {}) }],
  fieldDefaults: { unit },
})

/** The panels of one object: a Pod's CPU and memory by container, a Node's CPU, memory and load. None for another kind. */
export function relatedPanels(kind: string, name: string, namespace: string | undefined, rawJson?: Record<string, unknown>): RelatedPanel[] {
  if (kind === 'Pod' && namespace) {
    const own = `namespace=${promString(namespace)},pod=${promString(name)},container!="",container!="POD"`
    return [
      { title: 'dashboards.related.cpu', panel: series(`sum by (container) (rate(container_cpu_usage_seconds_total{${own}}[5m]))`, 'count:cores', '{{container}}') },
      { title: 'dashboards.related.memory', panel: series(`sum by (container) (container_memory_working_set_bytes{${own}})`, 'bytes', '{{container}}') },
    ]
  }
  if (kind === 'Node') {
    const q = nodeQueries(name, nodeAddresses(rawJson))
    return [
      { title: 'dashboards.related.cpu', panel: series(q.cpu, 'percent') },
      { title: 'dashboards.related.memory', panel: series(q.memory, 'percent') },
      { title: 'dashboards.related.load', panel: series(q.load1, 'none') },
    ]
  }
  return []
}
