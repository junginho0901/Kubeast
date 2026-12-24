import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, Member, RoleWithDetails } from '@/services/api'
import { useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Plus, Pencil, Search, Trash2, Shield, X, Check, Users } from 'lucide-react'
import { ModalOverlay } from '@/components/ModalOverlay'
import { ModalFrame } from '@/components/ModalFrame'
import { modalButton } from '@/components/modalStyles'
import { ListPager } from '@/components/ListPager'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import { AdaptiveTableFillerRows } from '@/components/AdaptiveTableFillerRows'
import { usePermission } from '@/hooks/usePermission'
import { useAdaptiveTable } from '@/hooks/useAdaptiveTable'
import { pageOf } from '@/utils/listPages'
import { newRolePermissions, roleReadsNoList } from '@/utils/permissions'
import { customRoleGroup, roleEditEndsSessions, roleGroupSlug, takenRoleName, type TakenRoleName } from '@/utils/roleGroup'
import { useConfirm } from '@/services/confirm'
import { RefreshFailure } from '@/components/RefreshFailure'
import { announceCreated, announceDeleted, announceDone, clearDone } from '@/services/createdNoticeStore'
import { failureOf } from '@/hooks/useRefresh'
import { NAME_MAX } from '@/utils/nameLimits'
import { rolesMatching } from './admin/adminListSearch'

type PermCategory = { category: string; permissions: Array<{ key: string; description: string }> }

// The permission catalog comes from auth-service in English; translate it by
// key here. "." and "*" are i18next separators / awkward in keys, so map them.
const i18nKey = (s: string) => s.toLowerCase().replace(/\*/g, 'all').replace(/[^a-z0-9]+/g, '_')

const ROLE_COLUMNS = 5

export default function AdminRoles() {
  const queryClient = useQueryClient()
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, opts?: Record<string, any>) =>
    t(key, { defaultValue: fallback, ...opts })
  const confirm = useConfirm()

  const [editingRole, setEditingRole] = useState<RoleWithDetails | null>(null)
  const [isCreating, setIsCreating] = useState(false)
  const [formName, setFormName] = useState('')
  const [formDesc, setFormDesc] = useState('')
  const [formPerms, setFormPerms] = useState<Set<string>>(new Set())
  const [formError, setFormError] = useState<string | null>(null)
  // Save pressed with no name: why, as the field was at the press, said under it until a name is typed, as Teams says
  // its name's; each press draws the line anew
  const [nameProblem, setNameProblem] = useState<{ blank: boolean; press: number } | null>(null)
  const nameId = useId()
  const nameProblemId = useId()
  const nameRef = useRef<HTMLInputElement>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [usersRole, setUsersRole] = useState<RoleWithDetails | null>(null)

  const { has: hasPerm, permissions: myPermissions } = usePermission()
  const canListUsers = hasPerm('admin.users.read')

  const { data: roles = [], isLoading, error: rolesError, errorUpdatedAt: rolesErrorAt, refetch: readRolesAgain } = useQuery({
    queryKey: ['roles'],
    queryFn: api.listRoles,
  })

  const { data: allUsers = [] } = useQuery<Member[]>({
    queryKey: ['admin-users', 'all'],
    queryFn: api.adminListAllUsers,
    enabled: canListUsers,
    staleTime: 10000,
  })

  const roleMembers = usersRole
    ? allUsers.filter((u) => u.role?.id === usersRole.id)
    : []

  // the page is as high as the screen; the table pages the roles, as many as fit (or the footer's fixed choice)
  // the description a row shows: a system role's in the viewer's language
  const shownDescription = (role: RoleWithDetails) => (role.is_system
    ? tr(`adminRoles.systemRoles.${role.name.toLowerCase()}`, role.description || '-')
    : (role.description || '-'))
  const [search, setSearch] = useState('')
  const found = rolesMatching(roles, search, shownDescription)
  const [page, setPage] = useState(1)
  const { containerRef, bodyRef, theadRef, firstRowRef, rowsPerPage } = useAdaptiveTable({ recalculationKey: `${isLoading}:${found.length}` })
  const shown = pageOf(found, page, rowsPerPage)

  const { data: permCatalog = [] } = useQuery<PermCategory[]>({
    queryKey: ['permissions'],
    queryFn: api.listPermissions,
  })

  // why a name is taken, in the viewer's language: the field's own check and auth-service's role_name_taken answer
  const takenText = (taken: TakenRoleName, name: string) => {
    if (taken.builtin && taken.sameName) return tr('adminRoles.nameTakenBuiltinSame', 'Role "{{role}}" already exists: it is a built-in role.', { role: taken.role })
    if (taken.sameName) return tr('adminRoles.nameTakenSame', 'Role "{{role}}" already exists. Choose another name.', { role: taken.role })
    if (taken.builtin) return tr('adminRoles.nameTakenBuiltin', 'Taken: it is the built-in role {{role}} apart from letter case or spaces.', { role: taken.role })
    if (taken.role) {
      return tr('adminRoles.nameTakenGroup', 'On a cluster this name acts as the same Kubernetes group as role "{{role}}" ({{group}}). Choose another name.', {
        role: taken.role, group: `kubeast:role:${roleGroupSlug(name)}`,
      })
    }
    return tr('adminRoles.nameTakenOther', "Another role's name makes the same group. Choose another name.")
  }
  const serverRefusal = (err: any, fallback: string) => {
    const data = err?.response?.data
    if (data?.code === 'role_name_taken') return takenText({ role: data.role ?? '', builtin: !!data.builtin, sameName: !!data.same_name }, formName)
    return data?.detail || fallback
  }

  const createMutation = useMutation({
    mutationFn: (req: { name: string; description: string; permissions: string[] }) => api.adminCreateRole(req),
    onSuccess: (_, req) => {
      queryClient.invalidateQueries({ queryKey: ['roles'] })
      closeModal()
      // the new role may sit on another page of the list: the line under the header names it
      announceCreated(window.location.pathname, [{ kind: 'Role', name: req.name }])
    },
    // The server says why (unknown permission, permission ceiling, a taken name): show it.
    onError: (err: any) => setFormError(serverRefusal(err, tr('adminRoles.createError', 'Failed to create role'))),
  })

  const updateMutation = useMutation({
    onMutate: () => clearDone(),
    mutationFn: ({ id, ...req }: { id: number; name: string; description: string; permissions: string[] }) =>
      api.adminUpdateRole(id, req),
    onSuccess: (_, req) => {
      queryClient.invalidateQueries({ queryKey: ['roles'] })
      closeModal()
      announceDone(window.location.pathname, 'adminRoles.saved', 'Saved role {{name}}', { name: req.name })
    },
    onError: (err: any) => setFormError(serverRefusal(err, tr('adminRoles.updateError', 'Failed to update role'))),
  })

  const deleteMutation = useMutation({
    mutationFn: ({ id }: { id: number; name: string }) => api.adminDeleteRole(id),
    onMutate: () => setDeleteError(null),
    onSuccess: (_, vars) => {
      queryClient.invalidateQueries({ queryKey: ['roles'] })
      announceDeleted(window.location.pathname, { kind: 'Role', name: vars.name })
    },
    // The server says why: a role still held or asked for comes with the counts.
    onError: (err: any, vars) => {
      const data = err?.response?.data
      setDeleteError(
        data?.code === 'role_in_use'
          ? t('adminRoles.deleteInUse', {
              defaultValue: 'Role "{{name}}" is still in use (accounts {{accounts}}, cluster grants {{grants}}, access requests {{requests}}). Give them another role first.',
              name: vars.name, accounts: data.accounts, grants: data.cluster_grants, requests: data.access_requests,
            })
          : data?.detail || tr('adminRoles.deleteError', 'Failed to delete role'),
      )
    },
  })

  const closeModal = () => {
    setEditingRole(null)
    setIsCreating(false)
    setFormName('')
    setFormDesc('')
    setFormPerms(new Set())
    setFormError(null)
    setNameProblem(null)
  }

  const openCreate = () => {
    setIsCreating(true)
    setEditingRole(null)
    setFormName('')
    setFormDesc('')
    setFormPerms(new Set(newRolePermissions(myPermissions)))
    setFormError(null)
    setNameProblem(null)
  }

  const openEdit = (role: RoleWithDetails) => {
    setEditingRole(role)
    setIsCreating(false)
    setFormName(role.name)
    setFormDesc(role.description)
    setFormPerms(new Set(role.permissions))
    setFormError(null)
    setNameProblem(null)
  }

  const togglePerm = (key: string) => {
    setFormPerms((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const handleSubmit = () => {
    const name = formName.trim()
    if (!name) {
      setNameProblem((p) => ({ blank: formName !== '', press: (p?.press ?? 0) + 1 }))
      // an earlier Save's failure is not about this press, so only this reason shows
      setFormError(null)
      nameRef.current?.focus()
      return
    }
    const perms = Array.from(formPerms)
    if (editingRole) {
      updateMutation.mutate({ id: editingRole.id, name, description: formDesc.trim(), permissions: perms })
    } else {
      createMutation.mutate({ name, description: formDesc.trim(), permissions: perms })
    }
  }

  const isModalOpen = isCreating || editingRole !== null
  const isSaving = createMutation.isPending || updateMutation.isPending
  // a name another role holds or acts as on a cluster: said under the field, and Save waits (auth-service refuses it)
  const nameTaken = isModalOpen && !editingRole?.is_system ? takenRoleName(formName, roles, editingRole) : null

  return (
    <div className="flex flex-col h-[calc(100vh-4rem-var(--app-bar-h,0px))] gap-4">
      <div className="page-head items-center shrink-0">
        <div>
          <h1 className="text-3xl font-semibold text-ink">{tr('adminRoles.title', 'Role Management')}</h1>
          <p className="mt-2 text-slate-400">
            {tr('adminRoles.subtitle', 'Create custom roles with fine-grained permissions')}
          </p>
        </div>
        <button
          data-testid="role-add"
          onClick={openCreate}
          className="btn btn-primary flex items-center gap-2"
        >
          <Plus className="w-4 h-4" />
          {tr('adminRoles.create', 'Create Role')}
        </button>
      </div>

      {deleteError && (
        <div className="shrink-0 rounded-lg border border-red-900/40 bg-red-950/30 px-3 py-2 text-sm text-red-200" role="alert" data-testid="admin-roles-delete-error">
          {deleteError}
        </div>
      )}

      <RefreshFailure failure={roles.length ? failureOf(rolesError, rolesErrorAt) : null} />

      <div className="relative shrink-0">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-400" />
        <input
          type="text"
          value={search}
          onChange={(e) => { setSearch(e.target.value); setPage(1) }}
          placeholder={tr('adminRoles.searchPlaceholder', 'Search roles by name, description or permission...')}
          aria-label={tr('adminRoles.searchPlaceholder', 'Search roles by name, description or permission...')}
          data-testid="roles-search"
          className="h-12 w-full pl-10 pr-4 bg-slate-700 border border-control rounded-lg text-sm text-ink placeholder-slate-400 focus:outline-hidden focus:ring-2 focus:ring-primary-500 focus:border-transparent"
        />
      </div>

      {isLoading ? (
        <div className="text-slate-400 text-sm">{tr('adminRoles.loading', 'Loading...')}</div>
      ) : (
        <div ref={containerRef} className="flex-1 min-h-0 flex flex-col rounded-xl border border-slate-700 bg-slate-800 overflow-hidden">
          <div ref={bodyRef} className="overflow-x-auto flex-1 min-h-0">
          <table className="w-full text-sm" data-testid="roles-table">
            <thead ref={theadRef} className="bg-slate-800 text-slate-400">
              <tr className="text-left">
                <th className="px-4 py-3">{tr('adminRoles.col.name', 'Name')}</th>
                <th className="px-4 py-3">{tr('adminRoles.col.description', 'Description')}</th>
                <th className="px-4 py-3">{tr('adminRoles.col.permissions', 'Permissions')}</th>
                <th className="px-4 py-3">{tr('adminRoles.col.type', 'Type')}</th>
                <th className="px-4 py-3 w-24"></th>
              </tr>
            </thead>
            <tbody>
              {shown.rows.map((role, idx) => {
                const memberCount = canListUsers
                  ? allUsers.filter((u) => u.role?.id === role.id).length
                  : null
                return (
                <tr key={role.id} data-testid={`role-row-${role.name}`} ref={idx === 0 ? firstRowRef : undefined} className="border-t border-slate-700 text-slate-200">
                  <td className="px-4 py-3 font-medium">
                    <button
                      type="button"
                      onClick={() => setUsersRole(role)}
                      disabled={!canListUsers}
                      className="inline-flex items-center gap-2 text-left hover:text-primary-300 hover:underline disabled:cursor-default disabled:hover:text-slate-200 disabled:hover:no-underline"
                      title={canListUsers ? tr('adminRoles.viewUsers', 'View users with this role') : ''}
                    >
                      <span>{role.name}</span>
                      {memberCount !== null && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-slate-700/50 px-2 py-0.5 text-[10px] font-normal text-slate-400">
                          <Users className="w-3 h-3" />
                          {memberCount}
                        </span>
                      )}
                    </button>
                    {role.same_group_as && (
                      <span
                        data-testid="role-same-group"
                        className="ml-2 inline-block rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] font-normal text-amber-300"
                        title={tr('adminRoles.sameGroupNote', 'Its name differs from role "{{role}}" only in letter case, spaces or punctuation, so it is not given on a cluster any more. A grant it already has acts as no role group where the other is a built-in role. Rename it.', { role: role.same_group_as })}
                      >
                        {tr('adminRoles.sameGroupHint', 'not grantable: same name as {{role}} apart from letter case or spaces', { role: role.same_group_as })}
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-slate-400">
                    {shownDescription(role)}
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex flex-wrap gap-1">
                      {role.permissions.slice(0, 5).map((p) => (
                        <span
                          key={p}
                          className="inline-block rounded-sm bg-slate-700/60 px-1.5 py-0.5 text-[11px] text-slate-300"
                        >
                          {p}
                        </span>
                      ))}
                      {role.permissions.length > 5 && (
                        <span className="inline-block rounded-sm bg-slate-700/60 px-1.5 py-0.5 text-[11px] text-slate-400">
                          +{role.permissions.length - 5}
                        </span>
                      )}
                      {role.permissions.length === 0 && (
                        <span className="text-xs text-slate-500">{tr('adminRoles.noPerms', 'No permissions')}</span>
                      )}
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    {role.is_system ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-primary-500/15 px-2 py-0.5 text-[10px] font-medium text-primary-400 border border-primary-500/20">
                        <Shield className="w-2.5 h-2.5" /> {tr('adminRoles.system', 'System')}
                      </span>
                    ) : (
                      <span className="text-xs text-slate-400">{tr('adminRoles.custom', 'Custom')}</span>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-1">
                      <button
                        data-testid={`role-edit-${role.name}`}
                        onClick={() => openEdit(role)}
                        className="rounded-sm p-1.5 text-slate-500 hover:text-primary-400 hover:bg-primary-950/30 transition-colors"
                        title={tr('adminRoles.edit', 'Edit')}
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      {!role.is_system && (
                        <button
                          data-testid={`role-delete-${role.name}`}
                          onClick={async () => {
                            const ok = await confirm({
                              title: tr('adminRoles.deleteTitle', 'Delete role'),
                              message: tr('adminRoles.deleteConfirm', 'Delete role "{{name}}"?', { name: role.name }),
                              confirmLabel: tr('adminRoles.delete', 'Delete'),
                              danger: true,
                            })
                            if (ok) deleteMutation.mutate({ id: role.id, name: role.name })
                          }}
                          disabled={deleteMutation.isPending}
                          className="rounded-sm p-1.5 text-slate-500 hover:text-red-400 hover:bg-red-950/30 transition-colors"
                          title={tr('adminRoles.delete', 'Delete')}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
                )
              })}
              {roles.length === 0 && <TableEmptyRow colSpan={ROLE_COLUMNS} resource="admin-roles" error={rolesError} onRetry={() => void readRolesAgain()} />}
              {roles.length > 0 && found.length === 0 && <TableEmptyRow colSpan={ROLE_COLUMNS} resource="admin-roles" searching />}
            </tbody>
            <AdaptiveTableFillerRows count={rowsPerPage - shown.rows.length} columnCount={ROLE_COLUMNS} />
          </table>
          </div>
          <ListPager columnsId="admin/roles" currentPage={shown.page} totalPages={shown.pages} total={found.length} rowsPerPage={rowsPerPage} onPageChange={setPage} testId="roles-pager" />
        </div>
      )}

      {/* Role users modal */}
      {usersRole && (
        <ModalOverlay onClose={() => setUsersRole(null)}>
          <div
            className="w-full max-w-2xl rounded-xl border border-hairline bg-slate-800 p-5 shadow-xl max-h-[80vh] flex flex-col"
            role="dialog"
            aria-modal="true"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between mb-5">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-slate-700">
                  <Users className="h-5 w-5 text-slate-400" />
                </div>
                <div>
                  <h2 className="text-lg font-semibold text-ink break-all">{usersRole.name}</h2>
                  <p className="text-sm text-slate-400">
                    {tr('adminRoles.usersWithRole', 'Users with this global (account-level) role')}
                    <span className="ml-2 text-slate-500">({roleMembers.length})</span>
                  </p>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {tr(
                      'adminRoles.usersWithRoleNote',
                      'This counts the global role only. Per-cluster access (Read/Write on a cluster) is granted separately in cluster access.',
                    )}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setUsersRole(null)}
                className="rounded-sm p-1.5 text-slate-400 hover:text-ink hover:bg-slate-800 hit-area-40"
                aria-label={tr('common.close', 'Close')}
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 min-h-0 overflow-auto rounded-lg border border-hairline">
              {roleMembers.length === 0 ? (
                <div className="p-8 text-center text-sm text-slate-500">
                  {tr('adminRoles.noUsers', 'No users assigned to this role.')}
                </div>
              ) : (
                <table className="w-full text-sm">
                  <thead className="bg-slate-800 sticky top-0 text-slate-400">
                    <tr className="text-left">
                      <th className="px-3 py-2.5">{tr('adminRoles.col.userName', 'Name')}</th>
                      <th className="px-3 py-2.5">{tr('adminRoles.col.userEmail', 'Email')}</th>
                      <th className="px-3 py-2.5">{tr('adminRoles.col.userTeam', 'Team')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {roleMembers.map((u) => (
                      <tr key={u.id} className="border-t border-slate-700 text-slate-200">
                        <td className="px-3 py-2.5">{u.name}</td>
                        <td className="px-3 py-2.5 text-slate-400">{u.email ?? '-'}</td>
                        <td className="px-3 py-2.5 text-slate-500">{u.team ?? '-'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>

            <div className="mt-5 flex justify-end">
              <button
                type="button"
                onClick={() => setUsersRole(null)}
                className="rounded-lg border border-slate-700 px-4 py-2 text-sm text-slate-300 hover:bg-slate-800"
              >
                {tr('adminRoles.closeUsers', 'Close')}
              </button>
            </div>
          </div>
        </ModalOverlay>
      )}

      {/* Create / Edit Modal */}
      {isModalOpen && (
        <ModalFrame
          size="lg"
          body="fill"
          testId="role-dialog"
          icon={
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-slate-700">
              <Shield className="h-5 w-5 text-slate-400" />
            </div>
          }
          title={editingRole ? tr('adminRoles.editTitle', 'Edit Role') : tr('adminRoles.createTitle', 'Create Role')}
          subtitle={editingRole?.is_system
            ? tr('adminRoles.systemNote', 'System role: name and permissions are fixed; only the description can change')
            : tr('adminRoles.customNote', 'Select permissions for this role (only ones you hold yourself)')}
          onClose={closeModal}
          busy={isSaving}
          footerStart={<span className="text-xs text-slate-500">{tr('adminRoles.selectedCount', '{{count}} permissions selected', { count: formPerms.size })}</span>}
          footer={
            <>
              <button type="button" onClick={closeModal} className={modalButton.cancel} disabled={isSaving}>
                {tr('adminRoles.cancel', 'Cancel')}
              </button>
              <button type="button" data-testid="role-save" onClick={handleSubmit} disabled={isSaving || !!nameTaken} className={modalButton.primary}>
                <Check className="w-4 h-4" />
                {isSaving
                  ? tr('adminRoles.saving', 'Saving...')
                  : editingRole
                    ? tr('adminRoles.save', 'Save')
                    : tr('adminRoles.createBtn', 'Create')}
              </button>
            </>
          }
        >
            {/* Form fields */}
            <div className="grid grid-cols-2 gap-4 mb-5">
              <div>
                <label htmlFor={nameId} className="block text-xs font-semibold text-slate-400 mb-1">
                  {tr('adminRoles.form.name', 'Role name')}
                </label>
                <input
                  id={nameId}
                  ref={nameRef}
                  value={formName}
                  maxLength={NAME_MAX}
                  onChange={(e) => {
                    setFormName(e.target.value)
                    if (e.target.value.trim()) setNameProblem(null)
                  }}
                  aria-invalid={nameProblem ? true : undefined}
                  aria-describedby={nameProblem ? nameProblemId : undefined}
                  disabled={editingRole?.is_system}
                  className="w-full rounded-lg border border-control bg-slate-900 px-3 py-2 text-sm text-ink placeholder:text-slate-500 focus:outline-hidden focus:ring-2 focus:ring-primary-400 disabled:opacity-50"
                  placeholder={tr('adminRoles.form.namePh', 'e.g. InfraManager')}
                />
                {nameProblem && (
                  <p key={nameProblem.press} id={nameProblemId} role="alert" data-testid="role-name-problem" className="mt-1 text-[11px] text-notice-text-failed">
                    {nameProblem.blank
                      ? tr('adminRoles.nameBlank', 'Enter a role name: spaces alone are not one.')
                      : tr('adminRoles.nameRequired', 'Enter a role name.')}
                  </p>
                )}
                {nameTaken && (
                  <p role="alert" data-testid="role-name-taken" className="mt-1 text-[11px] text-red-400">
                    {takenText(nameTaken, formName)}
                  </p>
                )}
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-400 mb-1">
                  {tr('adminRoles.form.desc', 'Description')}
                </label>
                <input
                  value={formDesc}
                  onChange={(e) => setFormDesc(e.target.value)}
                  className="w-full rounded-lg border border-control bg-slate-900 px-3 py-2 text-sm text-ink placeholder:text-slate-500 focus:outline-hidden focus:ring-2 focus:ring-primary-400"
                  placeholder={tr('adminRoles.form.descPh', 'e.g. Infrastructure team lead')}
                />
              </div>
            </div>

            {!editingRole?.is_system && customRoleGroup(formName) && (
              <p data-testid="role-group-hint" className="-mt-2 mb-5 text-xs text-slate-400">
                {tr(
                  'adminRoles.groupHint',
                  'On a cluster this role acts as the Kubernetes group {{group}}. Each cluster must allow and bind that group (chart auth.impersonation.customRoles), or every request there is refused.',
                  { group: customRoleGroup(formName) },
                )}
                {customRoleGroup(formName)?.includes('~') && (
                  <>
                    {' '}
                    {tr(
                      'adminRoles.groupHintEncoded',
                      'A character outside ASCII is written as ~ and its Unicode code point (운 → ~c6b4), so Korean names of one length still make different groups.',
                    )}
                  </>
                )}
              </p>
            )}

            {editingRole && !editingRole.is_system && roleEditEndsSessions(editingRole, formName, formPerms) && (
              <p data-testid="role-session-notice" className="-mt-2 mb-5 text-xs text-amber-300">
                {tr(
                  'adminRoles.sessionNotice',
                  'Saving this ends the sessions and API key tokens of the people holding this role, so they sign in again. You too, if you hold it.',
                )}
              </p>
            )}

            {!editingRole?.is_system && roleReadsNoList(formPerms) && (
              <p data-testid="role-no-list-hint" className="-mt-2 mb-5 text-xs text-amber-300">
                {tr(
                  'adminRoles.noListHint',
                  'As it stands this role\'s screens read no list. Choose resource.objects.read (lists and details) or resource.*.read.',
                )}
              </p>
            )}

            {/* Permission grid */}
            <div className="flex-1 min-h-0 overflow-y-auto space-y-4 pr-1">
              {permCatalog.map((cat) => (
                <div key={cat.category} className="border-t border-hairline pt-4">
                  <h3 className="text-sm font-semibold text-slate-200 mb-3">{tr(`adminRoles.catalog.category.${i18nKey(cat.category)}`, cat.category)}</h3>
                  {cat.category === 'Menu' && (
                    <p data-testid="role-menu-note" className="-mt-2 mb-3 text-[11px] text-slate-500">
                      {tr('adminRoles.menuNote', "Hides the group in the sidebar. Its screens and the AI's reads stay open: the permissions below and the cluster decide those.")}
                    </p>
                  )}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2">
                    {cat.permissions.map((p) => (
                      <label
                        key={p.key}
                        className="flex items-center gap-2.5 cursor-pointer group"
                      >
                        <input
                          type="checkbox"
                          checked={formPerms.has(p.key)}
                          onChange={() => togglePerm(p.key)}
                          disabled={editingRole?.is_system}
                          className="h-4 w-4 rounded-sm border-slate-600 bg-slate-900 accent-primary-500 focus:ring-primary-400 focus:ring-offset-0 disabled:opacity-50"
                        />
                        <div className="flex-1 min-w-0">
                          <span className="text-xs font-mono text-slate-300 group-hover:text-ink transition-colors break-all">
                            {p.key}
                          </span>
                          <span className="ml-2 text-[11px] text-slate-500">{tr(`adminRoles.catalog.permission.${i18nKey(p.key)}`, p.description)}</span>
                        </div>
                      </label>
                    ))}
                  </div>
                </div>
              ))}
            </div>

            {/* Error */}
            {formError && (
              <div className="mt-4 rounded-lg border border-red-900/40 bg-red-950/30 px-3 py-2 text-sm text-red-200">
                {formError}
              </div>
            )}

        </ModalFrame>
      )}
    </div>
  )
}
