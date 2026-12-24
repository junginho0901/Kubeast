import type { DrawerTabContext } from '@/modules/contract'
import { obsLineSwitches } from '@/utils/obsMenu'

// What the module's contract asks of the App map before anything else of it is fetched: kept apart from appMap.ts, whose code is a chunk of its own.

/** The kinds that have an App map: the workloads that own pods the call graph names as one box. */
export const APP_KINDS = ['Deployment', 'StatefulSet', 'DaemonSet'] as const
export const isAppKind = (kind: string | undefined): boolean => (APP_KINDS as readonly string[]).includes(kind ?? '')

export const APP_MAP_TAB_ID = 'appMap'

/**
 * Whether the drawer has the App map tab: a Deployment, StatefulSet or DaemonSet, in the Service map's own condition (the
 * install's call graph on and a metrics store reading it, `obsCalls`), with the module's key and the key the graph reads with.
 * An answer not in yet reads as no.
 */
export function appMapShown(ctx: DrawerTabContext): boolean {
  if (!isAppKind(ctx.kind) || !ctx.namespace) return false
  if (!obsLineSwitches(ctx.obs, { namespaceLimited: false, canListClusters: false }).obsCalls) return false
  return ctx.can('resource.dashboard.read') && ctx.can('resource.objects.read')
}
