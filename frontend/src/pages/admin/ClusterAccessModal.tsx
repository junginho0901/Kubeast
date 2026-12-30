import { useMemo, useState, type ReactNode } from 'react'
import { useQuery, useQueryClient, useMutation } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { ShieldCheck, Trash2, UserPlus } from '@/components/ui/icons'

import { ActionButton } from '@/components/ui/ActionButton'
import { Badge } from '@/components/ui/Badge'
import { Dialog } from '@/components/ui/Dialog'
import { LoadingSection } from '@/components/ui/LoadingSection'
import { ResultSection } from '@/components/ui/ResultSection'
import { SearchInput } from '@/components/ui/SearchInput'
import Select from '@/components/ui/Select'
import NamespaceScopeInput from '@/components/NamespaceScopeInput'
import { usePagination } from '@/components/resource-detail/usePagination'
import { api } from '@/services/api'
import type { ClusterMeta } from '@/services/api/clusters'
import { formatTime } from '@/utils/time'
import { refusalText } from './clusterAccessRefusal'
import { sameGroupRefusal } from '@/utils/roleGroup'
import { SnackbarNotice } from '@/components/ui/SnackbarNotice'
import { grantsMatching } from './clusterAccessView'
import { useConfirm } from '@/services/confirm'
import { addonList, addonNames, addonSaveNote, askBeforeGrantSave } from '@/utils/clusterAddons'
import { Avatar } from '@/components/ui/Avatar'
import { Divider } from '@/components/ui/Divider'

// Per-cluster access management (the inverse of the user-detail ClusterRoleMatrix):
// for ONE cluster, list every user granted a role on it and let an admin change
// the role, revoke it, or add another user. Backed by the same per-user grant API
// (setUserClusterRole / removeUserClusterRole) plus the reverse list endpoint.
// Global admins are not shown — they reach every cluster via "*". Changes take
// effect on the target user's next login (token re-issue). The grants page ten
// at a time, as a drawer's table does, so the window stays on the screen; the
// search looks in every grant.
//
// Pending/Member are account-level roles (no cluster perms), so they are not
// offered as a per-cluster grant.
const ACCOUNT_LEVEL_ROLES = new Set(['Pending', 'Member'])

const showNearest = (el: HTMLElement | null) => el?.scrollIntoView?.({ block: 'nearest' })

export default function ClusterAccessModal({
  cluster,
  onClose,
}: {
  cluster: ClusterMeta
  onClose: () => void
}) {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, options?: Record<string, unknown>) => t(key, { defaultValue: fallback, ...options })
  const queryClient = useQueryClient()
  const confirm = useConfirm()

  const grantsKey = ['cluster-user-roles', cluster.id]
  const { data: grants = [], isLoading, error: grantsError } = useQuery({
    queryKey: grantsKey,
    queryFn: () => api.getClusterUserRoles(cluster.id),
  })
  const { data: roles = [], error: rolesError } = useQuery({ queryKey: ['roles'], queryFn: api.listRoles, staleTime: 60_000 })
  const { data: allUsers = [], error: usersError } = useQuery({
    queryKey: ['admin-users', 'all'],
    queryFn: api.adminListAllUsers,
    staleTime: 30_000,
  })
  // Lists that did not come would read "No users have access" and "All users already granted".
  const grantsRefusal = refusalText(grantsError)
  const usersRefusal = refusalText(usersError)
  const rolesRefusal = refusalText(rolesError)
  // A save sends the grant's namespaces again, so it goes by a read that has answered: a grant still being read again
  // after a change holds the old list, and an old empty one lifts the limit. Asked outside the query cache: a cached
  // read waits for the connection while offline, and the save behind it would go out later.
  const readGrant = async (userId: string) => (await api.getClusterUserRoles(cluster.id)).find((g) => g.user_id === userId)
  const [refusal, setRefusal] = useState<string | null>(null)
  const [changed, setChanged] = useState<string | null>(null)
  // the read before a save: nothing else is pressed meanwhile, or the two changes would cross
  const [checking, setChecking] = useState(false)
  const userLabel = (userId: string) => {
    const g = grants.find((x) => x.user_id === userId) ?? allUsers.find((x) => x.id === userId)
    return g ? `${g.name} (${g.email})` : userId
  }

  const grantRoles = useMemo(() => roles.filter((r) => !ACCOUNT_LEVEL_ROLES.has(r.name)), [roles])
  // a role stored with another role's name in other capitals is not given (auth-service role_same_group): the list says so
  const sameGroupHint = (r: { same_group_as?: string }) =>
    r.same_group_as ? tr('adminRoles.sameGroupHint', 'not grantable: same name as {{role}} apart from letter case or spaces', { role: r.same_group_as }) : undefined
  const invalidate = () => queryClient.invalidateQueries({ queryKey: grantsKey })
  const [search, setSearch] = useState('')
  const matching = useMemo(() => grantsMatching(grants, search), [grants, search])

  // a role sharing another role's group is refused with role_same_group: said in the viewer's language
  const grantRefusal = (err: unknown) => {
    const shared = sameGroupRefusal(err)
    return shared
      ? tr('adminRoles.sameGroupRefused', 'Role "{{role}}" is not given on a cluster: its name differs from role "{{other}}" only in letter case, spaces or punctuation. Rename it in Role Management first.', shared)
      : refusalText(err)
  }
  const setMutation = useMutation({
    mutationFn: async (v: { userId: string; role: string; namespaces?: string[]; add?: boolean }) => {
      // A row changes its grant as it is now: one removed since is not made again, and a change of the namespaces alone
      // sends the role the grant has by now. Add does not replace a grant the list did not show: its empty namespaces box
      // would lift that grant's limit.
      const grant = await readGrant(v.userId)
      if (!v.add && !grant) {
        invalidate()
        throw new Error(tr('cluster.access.grantGone', 'The user no longer has a role on this cluster, so nothing was saved.'))
      }
      if (v.add && grant) {
        invalidate()
        throw new Error(tr('cluster.access.grantExists', 'The user already has a role on this cluster, so nothing was saved. Change it in the list.'))
      }
      if (!v.add && v.namespaces && grant) v.role = grant.role // the done line names what was sent
      return api.setUserClusterRole(v.userId, cluster.id, v.role, v.namespaces ?? grant?.namespaces)
    },
    onMutate: () => { setRefusal(null); setChanged(null) },
    onSuccess: (answer, v) => { invalidate(); setChanged(tr('cluster.access.roleSet', 'Set {{user}}: {{role}}', { user: userLabel(v.userId), role: v.role }) + addonSaveNote(tr, grantOf(v.userId)?.addons, answer?.addons)) },
    onError: (err) => setRefusal(grantRefusal(err)),
  })
  const removeMutation = useMutation({
    mutationFn: (userId: string) => api.removeUserClusterRole(userId, cluster.id),
    onMutate: () => { setRefusal(null); setChanged(null) },
    onSuccess: (_, userId) => { setChanged(tr('cluster.access.removed', 'Removed {{user}}.', { user: userLabel(userId) })); invalidate() },
    onError: (err) => setRefusal(refusalText(err)),
  })
  const pending = setMutation.isPending || removeMutation.isPending || checking
  const grantOf = (userId: string) => grants.find((g) => g.user_id === userId)
  // a save that can take the grant's addons with it is asked first
  const save = async (v: { userId: string; role: string; namespaces?: string[] }) => {
    let grant
    setChecking(true)
    try {
      grant = await readGrant(v.userId)
    } catch (err) {
      setRefusal(refusalText(err))
      return false
    } finally {
      setChecking(false)
    }
    const ok = await askBeforeGrantSave(confirm, tr, grant, v.namespaces ?? grant?.namespaces)
    if (ok) setMutation.mutate(v)
    return ok
  }

  // "Add user" row state — users without an existing grant on this cluster.
  const grantedIds = useMemo(() => new Set(grants.map((g) => g.user_id)), [grants])
  const addable = useMemo(
    () => allUsers.filter((u) => !grantedIds.has(u.id)),
    [allUsers, grantedIds],
  )
  const [addUserId, setAddUserId] = useState('')
  const [addRole, setAddRole] = useState('Read')
  const [addNamespaces, setAddNamespaces] = useState<string[]>([])

  const onAdd = () => {
    if (!addUserId) return
    // a refused grant keeps the choice on screen beside its reason
    setMutation.mutate({ userId: addUserId, role: addRole, namespaces: addNamespaces, add: true }, {
      onSuccess: () => {
        setAddUserId('')
        setAddNamespaces([])
      },
    })
  }

  return (
    <Dialog
      size="smd"
      body="scroll"
      icon={<ShieldCheck className="w-5 h-5 text-fg-neutral-muted shrink-0" />}
      title={tr('cluster.access.title', 'Cluster access')}
      subtitle={<span className="break-all">
        {cluster.display_name}
        {cluster.is_self_cluster && <Badge className="ml-2">self</Badge>}
      </span>}
      onClose={onClose}
      busy={pending}
      footer={<ActionButton size="small" className="hit-area-40" onClick={() => pending || onClose()}>{tr('common.close', 'Close')}</ActionButton>}
    >
        <p className="text-xs text-fg-neutral-muted">
          {tr(
            'cluster.access.note',
            'Users granted a role here can access this cluster (deny-by-default for everyone else). Global admins reach every cluster and are not listed. Changes apply after the user logs in again.',
          )}
        </p>

        {refusal && (
          <p key={refusal} ref={showNearest} className="mt-3 text-xs break-words text-fg-critical-contrast" role="alert" data-testid="cluster-access-refusal">
            {tr('cluster.access.changeError', 'Not changed: {{reason}}', { reason: refusal })}
          </p>
        )}
        {changed && <SnackbarNotice message={changed} tone="positive" testId="cluster-access-changed" onShown={() => setChanged(null)} />}

        {grants.length > 0 && (
          <SearchInput
            value={search}
            onValueChange={setSearch}
            placeholder={tr('cluster.access.search', 'Search by name or email…')}
            aria-label={tr('cluster.access.search', 'Search by name or email…')}
            data-testid="cluster-access-search"
            className="mt-4"
          />
        )}

        <div className="mt-4 space-y-1.5" data-testid="cluster-access-list">
          {isLoading ? (
            <LoadingSection size={24} />
          ) : grantsRefusal ? (
            <ResultSection size="small"
              tone="critical"
              data-testid="cluster-access-error"
              title={tr('cluster.access.readError', 'Could not read who has access to this cluster: {{reason}}', { reason: grantsRefusal })}
            />
          ) : grants.length === 0 ? (
            <ResultSection size="small" title={tr('cluster.access.empty', 'No users have access to this cluster yet.')} />
          ) : matching.length === 0 ? (
            <ResultSection size="small" title={t('common.noSearchResults', 'No results found.')} />
          ) : (
            // a new search starts again on its first page
            <TenAPage key={search} items={matching}>
              {(page, nav) => (
              <>
              {page.map((g) => (
              <div key={g.user_id} className="flex flex-wrap items-center justify-between gap-3 border-b border-stroke-neutral-muted py-3">
                <div className="flex min-w-60 flex-1 items-center gap-2">
                  <Avatar letter={g.name || g.email} size={24} />
                  <div className="min-w-0">
                    <div className="text-sm text-fg-neutral break-all">{g.name || g.email}</div>
                    <div className="text-xs text-fg-neutral-muted break-all">
                      {g.email}
                      {g.expires_at && (
                        <span className="ml-2 text-fg-warning-contrast" data-testid={`cluster-access-until-${g.user_id}`}>
                          {t('accessRequests.until', { defaultValue: 'until {{time}}', time: formatTime(g.expires_at) })}
                        </span>
                      )}
                    </div>
                    {addonList(g.addons).length > 0 && (
                      <div className="mt-1 flex flex-wrap items-center gap-1" data-testid={`cluster-access-addons-${g.user_id}`}>
                        <Badge>{addonNames(g.addons)}</Badge>
                        {!!g.namespaces?.length && <span className="text-xs text-fg-neutral-muted">{tr('clusterAddon.noEffect', 'no effect: limited to namespaces')}</span>}
                      </div>
                    )}
                  </div>
                </div>
                <div className="flex basis-full flex-wrap items-center justify-end gap-2 min-w-0">
                  <NamespaceScopeInput
                    testId={`cluster-access-namespaces-${g.user_id}`}
                    value={g.namespaces}
                    disabled={pending}
                    onCommit={(namespaces) => save({ userId: g.user_id, role: g.role, namespaces })}
                    className="min-w-40 flex-1"
                  />
                  <Select
                    size="small"
                    testId={`cluster-access-role-${g.user_id}`}
                    value={g.role}
                    disabled={pending}
                    onChange={(v) => void save({ userId: g.user_id, role: v })}
                    className="w-32"
                    options={grantRoles.map((r) => ({
                      value: r.name,
                      label: r.name,
                      testId: `cluster-access-role-${g.user_id}-opt-${r.name}`,
                      disabled: !!r.same_group_as,
                      listHint: sameGroupHint(r),
                    }))}
                  />
                  <ActionButton
                    size="xsmall"
                    variant="criticalWeak"
                    data-testid={`cluster-access-revoke-${g.user_id}`}
                    title={tr('cluster.access.revoke', 'Revoke')}
                    disabled={pending}
                    onClick={() => removeMutation.mutate(g.user_id)}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </ActionButton>
                </div>
              </div>
            ))}
              <div data-testid="cluster-access-pages">{nav}</div>
              </>
              )}
            </TenAPage>
          )}
        </div>

        {usersRefusal && (
          <p className="mt-3 text-xs text-fg-critical-contrast" role="alert" data-testid="cluster-access-error">
            {tr('cluster.access.usersError', 'Could not read the users: {{reason}}', { reason: usersRefusal })}
          </p>
        )}
        {rolesRefusal && (
          <p className="mt-3 text-xs text-fg-critical-contrast" role="alert" data-testid="cluster-access-error">
            {tr('cluster.access.rolesError', 'Could not read the roles: {{reason}}', { reason: rolesRefusal })}
          </p>
        )}

        {/* Add a user */}
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <Divider className="w-full mb-2" />
          <Select
                    size="small"
            testId="cluster-access-add-user"
            value={addUserId}
            onChange={setAddUserId}
            disabled={pending || addable.length === 0}
            className="flex-1 min-w-40"
            placeholder={
              addable.length === 0 && !usersRefusal
                ? tr('cluster.access.allAdded', 'All users already granted')
                : tr('cluster.access.selectUser', 'Select a user…')
            }
            options={addable.map((u) => ({
              value: u.id,
              label: u.email ? `${u.name || u.email} (${u.email})` : u.name || u.id,
              testId: `cluster-access-add-user-opt-${u.id}`,
            }))}
          />
          <NamespaceScopeInput
            testId="cluster-access-add-namespaces"
            value={addNamespaces}
            disabled={pending}
            onCommit={setAddNamespaces}
            className="w-40 shrink-0"
          />
          <Select
                    size="small"
            testId="cluster-access-add-role"
            value={addRole}
            onChange={setAddRole}
            disabled={pending}
            className="w-32 shrink-0"
            options={grantRoles.map((r) => ({
              value: r.name,
              label: r.name,
              testId: `cluster-access-add-role-opt-${r.name}`,
              disabled: !!r.same_group_as,
              listHint: sameGroupHint(r),
            }))}
          />
          <ActionButton
            variant="brandSolid"
            size="small"
            data-testid="cluster-access-add-btn"
            onClick={onAdd}
            disabled={pending || !addUserId}
            loading={pending}
          >
            <UserPlus className="w-4 h-4" />
            {tr('cluster.access.add', 'Add')}
          </ActionButton>
        </div>
    </Dialog>
  )
}

// A list paged ten at a time with the drawers' pager; keyed by its search so a new search shows its first page.
function TenAPage<T>({ items, children }: { items: T[]; children: (page: T[], nav: ReactNode) => ReactNode }) {
  const { items: page, nav } = usePagination(items, 10)
  return <>{children(page, nav)}</>
}
