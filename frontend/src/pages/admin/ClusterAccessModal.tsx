import { useMemo, useState, type ReactNode } from 'react'
import { useQuery, useQueryClient, useMutation } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { ShieldCheck, Loader2, Search, Trash2, UserPlus, X } from 'lucide-react'

import { ModalOverlay } from '@/components/ModalOverlay'
import CustomDropdown from '@/components/CustomDropdown'
import NamespaceScopeInput from '@/components/NamespaceScopeInput'
import { usePagination } from '@/components/resource-detail/usePagination'
import { api } from '@/services/api'
import type { ClusterMeta } from '@/services/api/clusters'
import { formatTime } from '@/utils/time'
import { refusalText } from './clusterAccessRefusal'
import { sameGroupRefusal } from '@/utils/roleGroup'
import { grantsMatching } from './clusterAccessView'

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
  const [refusal, setRefusal] = useState<string | null>(null)
  const [changed, setChanged] = useState<string | null>(null)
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
    mutationFn: ({ userId, role, namespaces }: { userId: string; role: string; namespaces?: string[] }) =>
      api.setUserClusterRole(userId, cluster.id, role, namespaces ?? grants.find((g) => g.user_id === userId)?.namespaces),
    onMutate: () => { setRefusal(null); setChanged(null) },
    onSuccess: (_, v) => { invalidate(); setChanged(tr('cluster.access.roleSet', 'Set {{user}}: {{role}}', { user: userLabel(v.userId), role: v.role })) },
    onError: (err) => setRefusal(grantRefusal(err)),
  })
  const removeMutation = useMutation({
    mutationFn: (userId: string) => api.removeUserClusterRole(userId, cluster.id),
    onMutate: () => { setRefusal(null); setChanged(null) },
    onSuccess: (_, userId) => { setChanged(tr('cluster.access.removed', 'Removed {{user}}', { user: userLabel(userId) })); invalidate() },
    onError: (err) => setRefusal(refusalText(err)),
  })
  const pending = setMutation.isPending || removeMutation.isPending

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
    setMutation.mutate({ userId: addUserId, role: addRole, namespaces: addNamespaces }, {
      onSuccess: () => {
        setAddUserId('')
        setAddNamespaces([])
      },
    })
  }

  return (
    <ModalOverlay onClose={() => pending || onClose()}>
      <div className="w-full max-w-lg max-h-[85vh] overflow-y-auto rounded-xl border border-hairline bg-slate-800 p-5 shadow-xl">
        <div className="flex items-start justify-between">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-5 h-5 text-slate-400 shrink-0" />
            <div>
              <h3 className="text-lg font-semibold text-ink">
                {tr('cluster.access.title', 'Cluster access')}
              </h3>
              <p className="text-xs text-slate-400 break-all">
                {cluster.display_name}
                {cluster.is_self_cluster && (
                  <span className="ml-2 text-[10px] px-1.5 py-0.5 rounded-sm bg-slate-700 text-slate-300">self</span>
                )}
              </p>
            </div>
          </div>
          <button type="button" onClick={() => pending || onClose()} className="text-slate-400 hover:text-ink hit-area-40" aria-label={tr('common.close', 'Close')}>
            <X className="w-5 h-5" />
          </button>
        </div>

        <p className="mt-3 text-xs text-slate-400">
          {tr(
            'cluster.access.note',
            'Users granted a role here can access this cluster (deny-by-default for everyone else). Global admins reach every cluster and are not listed. Changes apply after the user logs in again.',
          )}
        </p>

        {refusal && (
          <p key={refusal} ref={showNearest} className="mt-3 text-xs break-words text-red-300" role="alert" data-testid="cluster-access-refusal">
            {tr('cluster.access.changeError', 'Not changed: {{reason}}', { reason: refusal })}
          </p>
        )}
        {changed && (
          <p key={changed} ref={showNearest} className="mt-3 text-xs break-words text-notice-text-succeeded" role="status" data-testid="cluster-access-changed">{changed}</p>
        )}

        {grants.length > 0 && (
          <div className="relative mt-4">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={tr('cluster.access.search', 'Search by name or email…')}
              aria-label={tr('cluster.access.search', 'Search by name or email…')}
              data-testid="cluster-access-search"
              className="h-10 w-full pl-9 pr-3 bg-slate-900/40 border border-slate-600 rounded-lg text-sm text-ink placeholder-slate-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-400 focus:border-primary-500"
            />
          </div>
        )}

        <div className="mt-4 space-y-1.5" data-testid="cluster-access-list">
          {isLoading ? (
            <div className="text-xs text-slate-400 py-2">…</div>
          ) : grantsRefusal ? (
            <p className="text-xs text-red-300 py-3" role="alert" data-testid="cluster-access-error">
              {tr('cluster.access.readError', 'Could not read who has access to this cluster: {{reason}}', { reason: grantsRefusal })}
            </p>
          ) : grants.length === 0 ? (
            <div className="text-xs text-slate-400 py-3 text-center">
              {tr('cluster.access.empty', 'No users have access to this cluster yet.')}
            </div>
          ) : matching.length === 0 ? (
            <div className="text-xs text-slate-400 py-3 text-center">{t('common.noSearchResults', 'No results found.')}</div>
          ) : (
            // a new search starts again on its first page
            <TenAPage key={search} items={matching}>
              {(page, nav) => (
              <>
              {page.map((g) => (
              <div key={g.user_id} className="flex flex-wrap items-center justify-between gap-3 border-b border-hairline py-3">
                <div className="min-w-40 flex-1">
                  <div className="text-sm text-ink break-all">{g.name || g.email}</div>
                  <div className="text-xs text-slate-400 break-all">
                    {g.email}
                    {g.expires_at && (
                      <span className="ml-2 text-amber-300" data-testid={`cluster-access-until-${g.user_id}`}>
                        {t('accessRequests.until', { defaultValue: 'until {{time}}', time: formatTime(g.expires_at) })}
                      </span>
                    )}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                  <NamespaceScopeInput
                    testId={`cluster-access-namespaces-${g.user_id}`}
                    value={g.namespaces}
                    disabled={pending}
                    onCommit={(namespaces) => setMutation.mutate({ userId: g.user_id, role: g.role, namespaces })}
                    className="w-40"
                  />
                  <CustomDropdown
                    testId={`cluster-access-role-${g.user_id}`}
                    value={g.role}
                    disabled={pending}
                    onChange={(v) => setMutation.mutate({ userId: g.user_id, role: v })}
                    className="w-32"
                    options={grantRoles.map((r) => ({
                      value: r.name,
                      label: r.name,
                      testId: `cluster-access-role-${g.user_id}-opt-${r.name}`,
                      disabled: !!r.same_group_as,
                      listHint: sameGroupHint(r),
                    }))}
                  />
                  <button
                    type="button"
                    data-testid={`cluster-access-revoke-${g.user_id}`}
                    title={tr('cluster.access.revoke', 'Revoke')}
                    disabled={pending}
                    onClick={() => removeMutation.mutate(g.user_id)}
                    className="rounded-lg border border-red-900/60 p-1.5 text-red-300 hover:bg-red-900/20 disabled:opacity-50"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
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
          <p className="mt-3 text-xs text-red-300" role="alert" data-testid="cluster-access-error">
            {tr('cluster.access.usersError', 'Could not read the users: {{reason}}', { reason: usersRefusal })}
          </p>
        )}
        {rolesRefusal && (
          <p className="mt-3 text-xs text-red-300" role="alert" data-testid="cluster-access-error">
            {tr('cluster.access.rolesError', 'Could not read the roles: {{reason}}', { reason: rolesRefusal })}
          </p>
        )}

        {/* Add a user */}
        <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-hairline pt-4">
          <CustomDropdown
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
          <CustomDropdown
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
          <button
            type="button"
            data-testid="cluster-access-add-btn"
            onClick={onAdd}
            disabled={pending || !addUserId}
            className="flex items-center gap-1 rounded-lg bg-primary-600 px-3 py-1.5 text-sm text-white hover:bg-primary-700 disabled:opacity-50"
          >
            {pending ? <Loader2 className="w-4 h-4 animate-spin" /> : <UserPlus className="w-4 h-4" />}
            {tr('cluster.access.add', 'Add')}
          </button>
        </div>
      </div>
    </ModalOverlay>
  )
}

// A list paged ten at a time with the drawers' pager; keyed by its search so a new search shows its first page.
function TenAPage<T>({ items, children }: { items: T[]; children: (page: T[], nav: ReactNode) => ReactNode }) {
  const { items: page, nav } = usePagination(items, 10)
  return <>{children(page, nav)}</>
}
