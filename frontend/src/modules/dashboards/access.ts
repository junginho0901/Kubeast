// What dashboards-service lets a person change or export (internal/api refusalOf and export): a change asks
// resource.dashboard.write on the dashboard's cluster ("*" for a dashboard of the cluster the viewer picks), and a
// change or an export a grant there that is not limited to namespaces, which changes, imports and exports no
// dashboard. A saved dashboard may also be "view only" for others (edit_access "owner"): the service answers can_edit
// for it, and the screens ask changesDashboard. The screens offer no control the service would refuse, as Explore's
// "Add to dashboard"; the service refuses whatever comes all the same.

import { hasPermission, parsePermissions } from '@/utils/permissions'

const WRITE = 'resource.dashboard.write'
const MANAGE = 'resource.dashboard.manage'

/** The part of /auth/me these read. */
export interface Grants {
  permissions_matrix?: unknown
  cluster_namespaces?: Record<string, string[]>
}

const keyOf = (cluster: string) => cluster || '*'

/** The grant on the cluster is limited to namespaces (cluster_namespaces, read as Explore reads it). */
export const limitedOn = (me: Grants | undefined, cluster: string): boolean => !!me?.cluster_namespaces?.[keyOf(cluster)]?.length

/** The cluster's write alone: playlists and library variables. A saved dashboard is asked of changesDashboard, a new one of makesOn. */
export function changesOn(me: Grants | undefined, cluster: string): boolean {
  return hasPermission(parsePermissions(me?.permissions_matrix), WRITE, keyOf(cluster)) && !limitedOn(me, cluster)
}

/** May make a new dashboard of the cluster. */
export const makesOn = (me: Grants | undefined, cluster: string): boolean => changesOn(me, cluster)

/** Who may change a saved dashboard, as the service answers it in an envelope or a list row; a server before "view only" answers neither. */
export interface EditFacts {
  edit_access?: EditAccess
  can_edit?: boolean
}

export type EditAccess = 'inherit' | 'owner'

/** The service's can_edit where it answered one, else what the screen knows without it. */
export const canEditOr = (row: EditFacts | undefined, otherwise: boolean): boolean => (typeof row?.can_edit === 'boolean' ? row.can_edit : otherwise)

/** May change this saved dashboard of the cluster: edit it, restore a version, note it, delete it; a library panel or variable the same way. The service's answer counts the write, the namespaces and "view only". */
export const changesDashboard = (me: Grants | undefined, row: EditFacts | undefined, cluster: string): boolean => canEditOr(row, changesOn(me, cluster))

/**
 * The service says no to a person who holds the cluster's write by a grant not limited to namespaces: the dashboard
 * itself is closed to them ("view only"). Asked of can_edit, not of edit_access, which only draws the mark, so another
 * rule of the service that closes one dashboard reads the same.
 */
export const mayOnlyView = (me: Grants | undefined, row: EditFacts | undefined, cluster: string): boolean => row?.can_edit === false && changesOn(me, cluster)

/**
 * Why a library panel or variable takes no save from this person, as the service answers it: "view only" for others, or
 * no right to change the item on its cluster; null where the service does not say no.
 */
export const libraryClosed = (row: EditFacts | undefined): 'libraryAsk' | 'libraryNoWrite' | null =>
  (row?.can_edit === false ? (row.edit_access === 'owner' ? 'libraryAsk' : 'libraryNoWrite') : null)

/**
 * Whether another than the dashboard's owner (and the administrators) may change a library panel or variable the
 * dashboard draws: the owner's own one left open ('own'), another person's, whose author always may ('other'), one the
 * lists do not hold ('unknown'), or nobody (null).
 */
export function linkOpenness(item: { visibility?: string; owner_user_id?: string; edit_access?: EditAccess } | undefined, dashboardOwner: string): 'own' | 'other' | 'unknown' | null {
  if (!item) return 'unknown'
  if (item.owner_user_id !== dashboardOwner) return 'other'
  return item.visibility === 'shared' && item.edit_access !== 'owner' ? 'own' : null
}

/** Holds the administrator's key over the cluster's dashboards, which turns "view only" on and off on another's. */
export function managesOn(me: Grants | undefined, cluster: string): boolean {
  return hasPermission(parsePermissions(me?.permissions_matrix), MANAGE, keyOf(cluster)) && !limitedOn(me, cluster)
}

/** Administers the dashboards of some cluster: who is offered the Manage tab. */
export function managesSomewhere(me: Grants | undefined): boolean {
  return Object.keys(parsePermissions(me?.permissions_matrix)).some((c) => managesOn(me, c))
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
