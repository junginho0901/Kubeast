// What dashboards-service lets a person change or export (internal/api refusalOf and export): a change asks
// resource.dashboard.write on the dashboard's cluster ("*" for a dashboard of the cluster the viewer picks), and a
// change or an export a grant there that is not limited to namespaces, which changes, imports and exports no
// dashboard. The screens offer no control the service would refuse, as Explore's "Add to dashboard"; the service
// refuses whatever comes all the same.

import { hasPermission, parsePermissions } from '@/utils/permissions'

const WRITE = 'resource.dashboard.write'

/** The part of /auth/me these read. */
export interface Grants {
  permissions_matrix?: unknown
  cluster_namespaces?: Record<string, string[]>
}

const keyOf = (cluster: string) => cluster || '*'

/** The grant on the cluster is limited to namespaces (cluster_namespaces, read as Explore reads it). */
export const limitedOn = (me: Grants | undefined, cluster: string): boolean => !!me?.cluster_namespaces?.[keyOf(cluster)]?.length

/** May change a dashboard of the cluster: edit it, restore a version, delete it. */
export function changesOn(me: Grants | undefined, cluster: string): boolean {
  return hasPermission(parsePermissions(me?.permissions_matrix), WRITE, keyOf(cluster)) && !limitedOn(me, cluster)
}

/** May change a dashboard on some cluster: import one, make a new one. */
export function changesSomewhere(me: Grants | undefined): boolean {
  const matrix = parsePermissions(me?.permissions_matrix)
  return Object.keys(matrix).some((c) => hasPermission(matrix, WRITE, c) && !limitedOn(me, c))
}

/** May export a dashboard of the cluster, which they read. */
export const exportsOn = (me: Grants | undefined, cluster: string): boolean => !limitedOn(me, cluster)

/** A dashboard locked against changes (Grafana's `editable: false`, kept in spec.ext): a guard against a slip, never a permission. */
export const lockedOf = (d: { spec?: { ext?: Record<string, unknown> } } | undefined): boolean => d?.spec?.ext?.editable === false

/** The dashboard with its lock set or lifted: only `spec.ext.editable` differs (a lifted lock writes `true`), the rest as it was. */
export function withLocked<T extends { spec: { ext?: Record<string, unknown> } }>(d: T, locked: boolean): T {
  if (lockedOf(d) === locked) return d
  return { ...d, spec: { ...d.spec, ext: { ...(d.spec.ext ?? {}), editable: !locked } } }
}
