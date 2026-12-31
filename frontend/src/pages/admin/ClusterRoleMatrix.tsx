import { useState } from 'react'
import { useQuery, useQueryClient, useMutation } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { ShieldCheck } from '@/components/ui/icons'

import { api } from '@/services/api'
import { clustersApi } from '@/services/api/clusters'
import { Badge } from '@/components/ui/Badge'
import { LoadingSection } from '@/components/ui/LoadingSection'
import { ProgressCircle } from '@/components/ui/ProgressCircle'
import { ResultSection } from '@/components/ui/ResultSection'
import Select from '@/components/ui/Select'
import NamespaceScopeInput from '@/components/NamespaceScopeInput'
import { usePermission } from '@/hooks/usePermission'
import { useConfirm } from '@/services/confirm'
import { ADDONS, addonList, addonNames, addonSaveNote, askBeforeGrantSave, type AddonChange } from '@/utils/clusterAddons'
import ClusterAddonControl from './ClusterAddonControl'
import { givesChartBoundRole } from '@/utils/adminAccess'
import { addonRefusalText, refusalText } from './clusterAccessRefusal'
import { sameGroupRefusal } from '@/utils/roleGroup'
import { SnackbarNotice } from '@/components/ui/SnackbarNotice'
import { Divider } from '@/components/ui/Divider'

interface Props {
  userID: string
  canEdit: boolean
  // The target user is a global admin ("*") → reaches every cluster
  // automatically, so per-cluster grants are unnecessary. null: not known, the roles were not read.
  userIsGlobalAdmin?: boolean | null
  // The admin's own account: shown read-only (the server refuses a change to one's own cluster access).
  isSelf?: boolean
}

// Per-user × per-cluster role grants (step 12), backed by the step-08 API.
// One row per registered cluster with a role dropdown ("none" = no access,
// deny-by-default). Changes apply on the user's NEXT login (token re-issue).
export default function ClusterRoleMatrix({ userID, canEdit: canEditUsers, userIsGlobalAdmin, isSelf }: Props) {
  const canEdit = canEditUsers && !isSelf
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, options?: Record<string, unknown>) => t(key, { defaultValue: fallback, ...options })
  const queryClient = useQueryClient()
  const confirm = useConfirm()
  // any account signing in with single sign-on is matched to its groups, a password account made by an admin too
  const { data: oidc } = useQuery({ queryKey: ['oidc-config'], queryFn: api.oidcConfig, staleTime: 60_000, retry: false })
  const ssoDecides = !!oidc?.addons_from_groups

  // Without the full cluster list, the clusters one reaches — the ones one may grant on (permission ceiling).
  const { has, permissions } = usePermission()
  const everyCluster = has('admin.clusters.list')
  // a role the chart binds is given only by a global admin or an Admin of the cluster (givesChartBoundRole)
  const { data: me } = useQuery({ queryKey: ['me'], queryFn: api.me, retry: false, staleTime: 30_000 })
  const chartBoundHeld = (clusterId: string) => !givesChartBoundRole(permissions, me?.cluster_roles, me?.cluster_namespaces, clusterId)
  const { data: clusters = [], error: clustersError } = useQuery({
    queryKey: ['clusters-all', everyCluster],
    queryFn: () => clustersApi.listClusters(!everyCluster),
    staleTime: 30_000,
  })
  const { data: roles = [], error: rolesError } = useQuery({ queryKey: ['roles'], queryFn: api.listRoles, staleTime: 60_000 })
  const { data: userRoles = {}, isLoading, error: userRolesError } = useQuery({
    queryKey: ['user-cluster-roles', userID],
    queryFn: () => api.getUserClusterRoles(userID),
    enabled: !!userID,
  })
  // The grants with their namespace scope (the role map above has no room for it).
  const { data: grants = [], error: grantsError } = useQuery({
    queryKey: ['user-cluster-grants', userID],
    queryFn: () => api.getUserClusterGrants(userID),
    enabled: !!userID,
  })
  const grantOf = (clusterId: string) => grants.find((g) => g.cluster_id === clusterId)
  const namespacesOf = (clusterId: string) => grantOf(clusterId)?.namespaces
  // Rows drawn from an answer that did not come would read "No access", and a change would send no namespaces.
  const readRefusal = refusalText(userRolesError ?? grantsError ?? clustersError)
  const rolesRefusal = refusalText(rolesError)
  // A save sends the grant's namespaces again, so it goes by a read that has answered: the list on screen is empty while
  // the grants are being read, and an empty list lifts the limit. Asked outside the query cache: a cached read waits
  // for the connection while offline, and the save behind it would go out later.
  const readGrant = async (clusterId: string) => (await api.getUserClusterGrants(userID)).find((g) => g.cluster_id === clusterId)
  const [refusal, setRefusal] = useState<string | null>(null)
  const [changed, setChanged] = useState<string | null>(null)
  // the read before a save: nothing else is pressed meanwhile, or the two changes would cross
  const [checking, setChecking] = useState(false)
  const clusterName = (id: string) => clusters.find((c) => c.id === id)?.display_name ?? id

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ['user-cluster-roles', userID] })
    queryClient.invalidateQueries({ queryKey: ['user-cluster-grants', userID] })
  }

  // a role sharing another role's group is refused with role_same_group: said in the viewer's language
  const grantRefusal = (err: unknown) => {
    const shared = sameGroupRefusal(err)
    return shared
      ? tr('adminRoles.sameGroupRefused', 'Role "{{role}}" is not given on a cluster: its name differs from role "{{other}}" only in letter case, spaces or punctuation. Rename it in Role Management first.', shared)
      : refusalText(err)
  }
  const setMutation = useMutation({
    mutationFn: async (v: { clusterId: string; role: string; namespaces?: string[]; add?: boolean }) => {
      // A row that showed a role changes that grant as it is now: one removed since is not made again, and a change of
      // the namespaces alone sends the role the grant has by now. A row that showed no role does not replace one the list
      // did not show.
      const grant = await readGrant(v.clusterId)
      if (!v.add && !grant) {
        invalidate()
        throw new Error(tr('admin.userClusterRoles.grantGone', 'The user no longer has a role on this cluster, so nothing was saved.'))
      }
      if (v.add && grant) {
        invalidate()
        throw new Error(tr('admin.userClusterRoles.grantExists', 'The user already has a role on this cluster, so nothing was saved. Change it in the list.'))
      }
      if (v.namespaces && grant) v.role = grant.role // the done line names what was sent
      return api.setUserClusterRole(userID, v.clusterId, v.role, v.namespaces ?? grant?.namespaces)
    },
    onMutate: () => { setRefusal(null); setChanged(null) },
    onSuccess: (answer, v) => { invalidate(); setChanged(tr('admin.userClusterRoles.roleSet', 'Set {{cluster}}: {{role}}', { cluster: clusterName(v.clusterId), role: v.role }) + addonSaveNote(tr, grantOf(v.clusterId)?.addons, answer?.addons)) },
    onError: (err) => setRefusal(grantRefusal(err)),
  })
  const removeMutation = useMutation({
    mutationFn: (clusterId: string) => api.removeUserClusterRole(userID, clusterId),
    onMutate: () => { setRefusal(null); setChanged(null) },
    onSuccess: (_, clusterId) => { invalidate(); setChanged(tr('admin.userClusterRoles.removed', 'Removed access to {{cluster}}.', { cluster: clusterName(clusterId) })) },
    onError: (err) => setRefusal(refusalText(err)),
  })
  const addonMutation = useMutation({
    mutationFn: ({ clusterId, addons }: { clusterId: string; addons: string[]; changed: AddonChange }) => api.setUserClusterAddons(userID, clusterId, addons),
    onMutate: () => { setRefusal(null); setChanged(null) },
    onSuccess: (_, v) => {
      invalidate()
      const addon = addonNames(v.changed.ids)
      const cluster = clusterName(v.clusterId)
      setChanged(v.changed.on
        ? tr('clusterAddon.added', '{{addon}} added on {{cluster}}. The user signs in again.', { addon, cluster })
        : tr('clusterAddon.removed', '{{addon}} removed on {{cluster}}. The user signs in again.', { addon, cluster }))
    },
    onError: (err) => setRefusal(addonRefusalText(err)),
  })
  const pending = setMutation.isPending || removeMutation.isPending || addonMutation.isPending || checking

  // a save that can take the grant's addons with it is asked first
  const save = async (v: { clusterId: string; role: string; namespaces?: string[] }) => {
    const add = !userRoles[v.clusterId]
    let grant
    setChecking(true)
    try {
      grant = await readGrant(v.clusterId)
    } catch (err) {
      setRefusal(refusalText(err))
      return false
    } finally {
      setChecking(false)
    }
    // a grant the row did not show is refused: nothing to ask about
    const ok = (add && !!grant) || await askBeforeGrantSave(confirm, tr, grant, v.namespaces ?? grant?.namespaces)
    if (ok) setMutation.mutate({ ...v, add })
    return ok
  }
  const onChange = (clusterId: string, role: string) => {
    if (role === '') removeMutation.mutate(clusterId)
    else void save({ clusterId, role })
  }
  const addonControl = (clusterId: string, name: string, role: string) => (
    <ClusterAddonControl
      clusterId={clusterId}
      clusterName={name}
      stored={grantOf(clusterId)?.addons}
      hasGrant={!!role || !!grantOf(clusterId)}
      namespaces={namespacesOf(clusterId)}
      rolePerms={roles.find((r) => r.name === role)?.permissions}
      disabled={!canEdit || pending}
      onChange={(addons, changed) => addonMutation.mutate({ clusterId, addons, changed })}
    />
  )
  // a global admin has no rows, and a stored addon must still be seen and removable
  const storedOnly = grants.filter((g) => addonList(g.addons).length > 0)

  return (
    <div>
      <Divider className="mb-3" />
      <div className="flex items-center gap-2 mb-1">
        <ShieldCheck className="w-4 h-4 text-fg-neutral-muted" />
        <h4 className="text-subsection-title text-fg-neutral">
          {tr('admin.userClusterRoles.title', 'Cluster access')}
        </h4>
        {pending && <ProgressCircle size={14} tone="neutral" />}
      </div>
      <p className="text-xs text-fg-neutral-muted mb-3">
        {tr(
          'admin.userClusterRoles.denyNote',
          'The user sees only the clusters you give a role on. Changes apply after the user signs in again.',
        )}{' '}
        {tr('admin.userClusterRoles.namespacesNote', 'A role can be limited to namespaces (the box next to it; empty = the whole cluster).')}
      </p>
      <p className="text-xs text-fg-neutral-muted mb-3">
        {tr('clusterAddon.about', "{{addon}} lets the user create, change and delete a cluster's dashboards without changing the role. It also opens writing saved views, playlists, library panels and variables, and the Grafana import.", { addon: ADDONS[0].name })}
      </p>
      {ssoDecides && (
        <p className="text-xs text-fg-warning-strong mb-3" data-testid="cluster-addon-sso">
          {tr('clusterAddon.sso', "If this user signs in with single sign-on, its groups decide {{addon}} at that sign-in.", { addon: ADDONS[0].name })}
        </p>
      )}
      {isSelf && (
        <p className="text-xs text-fg-warning-strong mb-3" data-testid="cluster-role-matrix-self">
          {tr('admin.userClusterRoles.self', 'This is your own account: your cluster access is changed by another admin or through an access request.')}
        </p>
      )}

      {refusal && (
        <p className="text-xs text-fg-critical-contrast mb-3" role="alert" data-testid="cluster-role-matrix-refusal">
          {tr('admin.userClusterRoles.changeError', 'Not changed: {{reason}}', { reason: refusal })}
        </p>
      )}
      {changed && <SnackbarNotice message={changed} tone="positive" testId="cluster-role-matrix-changed" onShown={() => setChanged(null)} />}
      {userIsGlobalAdmin !== null && !userIsGlobalAdmin && !readRefusal && rolesRefusal && (
        <p className="text-xs text-fg-critical-contrast mb-3" role="alert" data-testid="cluster-role-matrix-error">
          {tr('admin.userClusterRoles.rolesError', 'Could not read the roles, so none can be chosen: {{reason}}', { reason: rolesRefusal })}
        </p>
      )}

      {userIsGlobalAdmin ? (
        <div>
          <p className="text-sm text-fg-neutral-muted py-2">
            {tr('admin.userClusterRoles.adminAll', 'Global admin: reaches every cluster automatically.')}
          </p>
          {grantsError && (
            <p className="text-xs text-fg-critical-contrast" role="alert" data-testid="cluster-role-matrix-error">
              {tr('admin.userClusterRoles.readError', "Could not read this user's cluster access: {{reason}}", { reason: refusalText(grantsError) })}
            </p>
          )}
          {storedOnly.map((g) => (
            <div key={g.cluster_id} className="flex flex-wrap items-center justify-between gap-3 py-1.5">
              <span className="text-sm text-fg-neutral break-all">{clusterName(g.cluster_id)}</span>
              {addonControl(g.cluster_id, clusterName(g.cluster_id), g.role)}
            </div>
          ))}
        </div>
      ) : isLoading || (userIsGlobalAdmin === null && !rolesRefusal) ? (
        <LoadingSection size={24} />
      ) : userIsGlobalAdmin === null ? (
        <ResultSection size="small" tone="critical" data-testid="cluster-role-matrix-unknown" title={tr('admin.userClusterRoles.adminUnknown', 'Could not read the roles, so whether this user reaches every cluster is not known: {{reason}}', { reason: rolesRefusal })} />
      ) : readRefusal ? (
        <ResultSection size="small" tone="critical" data-testid="cluster-role-matrix-error" title={tr('admin.userClusterRoles.readError', "Could not read this user's cluster access: {{reason}}", { reason: readRefusal })} />
      ) : clusters.length === 0 ? (
        <ResultSection size="small" title={tr('admin.userClusterRoles.noClusters', 'No clusters registered.')} />
      ) : (
        <div className="space-y-1.5" data-testid="cluster-role-matrix">
          {clusters.map((c) => {
            const current = userRoles[c.id] ?? ''
            return (
              <div key={c.id} className="flex flex-wrap items-center justify-between gap-3 py-1.5">
                <span className="min-w-40 flex-1 text-sm text-fg-neutral break-all">
                  {c.display_name}
                  {c.is_self_cluster && (
                    <Badge className="ml-2">self</Badge>
                  )}
                </span>
                {current && (
                  <NamespaceScopeInput
                    testId={`cluster-role-${c.id}-namespaces`}
                    value={namespacesOf(c.id)}
                    disabled={!canEdit || pending}
                    onCommit={(namespaces) => save({ clusterId: c.id, role: current, namespaces })}
                    className="w-52 shrink-0"
                  />
                )}
                {/* Pending/Member are account-level (no cluster perms), so only
                    the access roles are offered per cluster. */}
                <Select
                  size="small"
                  testId={`cluster-role-${c.id}`}
                  value={current}
                  disabled={!canEdit || pending}
                  onChange={(v) => onChange(c.id, v)}
                  className="w-40 shrink-0"
                  options={[
                    { value: '', label: tr('admin.userClusterRoles.none', 'No access'), testId: `cluster-role-${c.id}-opt-none` },
                    ...roles
                      .filter((r) => !['Pending', 'Member'].includes(r.name))
                      .map((r) => {
                        const held = !!r.chart_bound && chartBoundHeld(c.id)
                        // auth-service refuses a role sharing another role's group (role_same_group)
                        return {
                          value: r.name,
                          label: r.name,
                          testId: `cluster-role-${c.id}-opt-${r.name}`,
                          disabled: held || !!r.same_group_as,
                          listHint: r.same_group_as
                            ? tr('adminRoles.sameGroupHint', 'not grantable: same name as {{role}} apart from letter case or spaces', { role: r.same_group_as })
                            : held ? tr('admin.userClusterRoles.chartBound', "a global admin or this cluster's Admin grants it") : undefined,
                        }
                      }),
                  ]}
                />
                {addonControl(c.id, c.display_name, current)}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
