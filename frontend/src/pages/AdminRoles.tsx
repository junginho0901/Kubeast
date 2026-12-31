import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, Member, RoleWithDetails } from '@/services/api'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Plus, Pencil, Trash2, Shield, Check, Users } from '@/components/ui/icons'
import { ActionButton } from '@/components/ui/ActionButton'
import { Badge } from '@/components/ui/Badge'
import { Card } from '@/components/ui/Card'
import { Dialog } from '@/components/ui/Dialog'
import { IconButton } from '@/components/ui/IconButton'
import { LinkButton } from '@/components/ui/LinkButton'
import { PageHead } from '@/components/ui/PageHead'
import PageShell from '@/components/ui/PageShell'
import { ResultSection } from '@/components/ui/ResultSection'
import { SearchInput } from '@/components/ui/SearchInput'
import { Table, TableBody, TableFillerRows, TableHead, Th, Td, TableSkeletonRows } from '@/components/ui/Table'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import { TextField } from '@/components/ui/TextField'
import { ListPager } from '@/components/ui/TablePagination'
import { Callout } from '@/components/ui/Callout'
import { Checkbox } from '@/components/ui/Checkbox'
import { Field } from '@/components/ui/Field'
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
import { Avatar } from '@/components/ui/Avatar'
import { Divider } from '@/components/ui/Divider'
import { ReadFailed } from '@/components/ReadFailed'
import { LoadingSection } from '@/components/ui/LoadingSection'
import { failureText } from '@/utils/failureText'
import { useReconfirm } from '@/hooks/useReconfirm'
import { keepForReauth, takeKept } from '@/services/identityConfirm'
import { heldPerson } from '@/services/personStorage'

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
  const nameRef = useRef<HTMLInputElement>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [usersRole, setUsersRole] = useState<RoleWithDetails | null>(null)

  const { has: hasPerm, permissions: myPermissions } = usePermission()
  const canListUsers = hasPerm('admin.users.read')

  const { data: roles = [], isLoading, error: rolesError, errorUpdatedAt: rolesErrorAt, refetch: readRolesAgain } = useQuery({
    queryKey: ['roles'],
    queryFn: api.listRoles,
  })

  const { data: allUsers = [], error: usersError, isLoading: usersLoading, refetch: readUsersAgain } = useQuery<Member[]>({
    queryKey: ['admin-users', 'all'],
    queryFn: api.adminListAllUsers,
    enabled: canListUsers,
    staleTime: 10000,
  })

  // with no users read there is nothing to count: no number, never 0
  const usersUnread = allUsers.length === 0 && !!usersError
  const membersKnown = canListUsers && !usersUnread && !usersLoading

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

  const { data: permCatalog = [], error: permError, refetch: readPermsAgain } = useQuery<PermCategory[]>({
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
    if (data?.code === 'last_admin') return t('adminRoles.lastAdmin', 'The built-in admin account is off and this would leave no admin with every permission who can sign in. Give another account the Admin role first.')
    if (data?.code === 'sso_role_name') return t('adminRoles.ssoRoleName', { defaultValue: 'Single sign-on gives this role by name ({{setting}}) and the built-in admin account is off. Change the chart value first, then rename or delete the role.', setting: data.setting })
    if (data?.code === 'role_name_taken') return takenText({ role: data.role ?? '', builtin: !!data.builtin, sameName: !!data.same_name }, formName)
    return data?.detail || fallback
  }

  // a role with an admin permission may ask who the person is again
  const reconfirm = useReconfirm()
  // what the form held when the person left for the identity provider
  const keepRole = (id: number | null, req: { name: string; description: string; permissions: string[] }) =>
    keepForReauth(heldPerson(), 'adminRole', { id, name: req.name, description: req.description, permissions: req.permissions })
  const [keptRole, setKeptRole] = useState<Record<string, unknown> | null>(null)
  useEffect(() => {
    const kept = takeKept(heldPerson(), 'adminRole')
    if (kept) setKeptRole(kept)
  }, [])
  useEffect(() => {
    if (!keptRole) return
    const role = keptRole.id == null ? null : roles.find((r) => r.id === Number(keptRole.id))
    // an edit opens once the roles are read
    if (role === undefined) return
    setEditingRole(role)
    setIsCreating(role === null)
    setFormName(String(keptRole.name ?? ''))
    setFormDesc(String(keptRole.description ?? ''))
    setFormPerms(new Set(Array.isArray(keptRole.permissions) ? keptRole.permissions.map(String) : []))
    setKeptRole(null)
  }, [keptRole, roles])

  const createMutation = useMutation({
    mutationFn: ({ name, description, permissions }: { name: string; description: string; permissions: string[]; sentAgain?: boolean }) =>
      api.adminCreateRole({ name, description, permissions }),
    onSuccess: (_, req) => {
      queryClient.invalidateQueries({ queryKey: ['roles'] })
      closeModal()
      // the new role may sit on another page of the list: the line under the header names it
      announceCreated(window.location.pathname, [{ kind: 'Role', name: req.name }])
    },
    // The server says why (unknown permission, permission ceiling, a taken name): show it.
    onError: (err: any, req) => {
      if (reconfirm.ask(err, req.sentAgain, () => createMutation.mutate({ ...req, sentAgain: true }), () => keepRole(null, req))) return
      setFormError(serverRefusal(err, tr('adminRoles.createError', 'Failed to create role')))
    },
  })

  const updateMutation = useMutation({
    onMutate: () => clearDone(),
    mutationFn: ({ id, name, description, permissions }: { id: number; name: string; description: string; permissions: string[]; sentAgain?: boolean }) =>
      api.adminUpdateRole(id, { name, description, permissions }),
    onSuccess: (_, req) => {
      queryClient.invalidateQueries({ queryKey: ['roles'] })
      closeModal()
      announceDone(window.location.pathname, 'adminRoles.saved', 'Saved role {{name}}', { name: req.name })
    },
    onError: (err: any, req) => {
      if (reconfirm.ask(err, req.sentAgain, () => updateMutation.mutate({ ...req, sentAgain: true }), () => keepRole(req.id, req))) return
      setFormError(serverRefusal(err, tr('adminRoles.updateError', 'Failed to update role')))
    },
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
          : serverRefusal(err, tr('adminRoles.deleteError', 'Failed to delete role')),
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
    <PageShell className="h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))]">
      <PageHead
        className="items-center shrink-0"
        title={tr('adminRoles.title', 'Role Management')}
        description={tr('adminRoles.subtitle', 'Create custom roles with fine-grained permissions')}
        actions={
          <ActionButton variant="brandSolid" data-testid="role-add" onClick={openCreate} prefixIcon={<Plus className="w-4 h-4" />}>
            {tr('adminRoles.create', 'Create Role')}
          </ActionButton>
        }
      />

      {deleteError && (
        <Callout tone="critical" className="shrink-0" role="alert" data-testid="admin-roles-delete-error">
          {deleteError}
        </Callout>
      )}

      <RefreshFailure failure={roles.length ? failureOf(rolesError, rolesErrorAt) : null} />

      <SearchInput size="small"
        className="shrink-0"
        value={search}
        onValueChange={(v) => { setSearch(v); setPage(1) }}
        placeholder={tr('adminRoles.searchPlaceholder', 'Search roles by name, description or permission…')}
        aria-label={tr('adminRoles.searchPlaceholder', 'Search roles by name, description or permission…')}
        data-testid="roles-search"
      />

      {isLoading ? (
        <Card className="overflow-hidden"><Table><TableBody divided={false}><TableSkeletonRows columns={5} label={tr('adminRoles.loading', 'Loading...')} /></TableBody></Table></Card>
      ) : (
        <Card ref={containerRef} fill className="overflow-hidden">
          {usersUnread && (
            <p role="alert" data-testid="role-counts-failed" className="mt-2 shrink-0 text-sm text-fg-critical break-words">
              {tr('adminOrg.membersError', 'Could not read the members: {{reason}}', { reason: failureText(usersError) })}
              <ActionButton size="xsmall" onClick={() => void readUsersAgain()} data-testid="role-counts-retry" className="ml-3">
                {tr('common.retry', 'Retry')}
              </ActionButton>
            </p>
          )}

          <div ref={bodyRef} className="overflow-x-auto flex-1 min-h-0">
          <Table data-testid="roles-table">
            <TableHead ref={theadRef}>
              <tr>
                <Th>{tr('adminRoles.col.name', 'Name')}</Th>
                <Th>{tr('adminRoles.col.description', 'Description')}</Th>
                <Th>{tr('adminRoles.col.permissions', 'Permissions')}</Th>
                <Th>{tr('adminRoles.col.type', 'Type')}</Th>
                <Th width={96} />
              </tr>
            </TableHead>
            <TableBody divided={false}>
              {shown.rows.map((role, idx) => {
                const memberCount = membersKnown
                  ? allUsers.filter((u) => u.role?.id === role.id).length
                  : null
                return (
                <tr key={role.id} data-testid={`role-row-${role.name}`} ref={idx === 0 ? firstRowRef : undefined} className="border-t border-stroke-neutral-muted text-fg-neutral">
                  <td className="px-4 py-3 font-medium">
                    <LinkButton
                      tone="neutral"
                      onClick={() => setUsersRole(role)}
                      disabled={!canListUsers}
                      className="text-fg-neutral inline-flex items-center gap-2 text-left"
                      title={canListUsers ? tr('adminRoles.viewUsers', 'View users with this role') : ''}
                    >
                      <span>{role.name}</span>
                      {memberCount !== null && <Badge icon={<Users />}>{memberCount}</Badge>}
                    </LinkButton>
                    {role.same_group_as && (
                      <Badge
                        tone="warning"
                        className="ml-2"
                        data-testid="role-same-group"
                        title={tr('adminRoles.sameGroupNote', 'Its name differs from role "{{role}}" only in letter case, spaces or punctuation, so it is not given on a cluster any more. A grant it already has acts as no role group where the other is a built-in role. Rename it.', { role: role.same_group_as })}
                      >
                        {tr('adminRoles.sameGroupHint', 'not grantable: same name as {{role}} apart from letter case or spaces', { role: role.same_group_as })}
                      </Badge>
                    )}
                  </td>
                  <td className="px-4 py-3 text-fg-neutral-muted">
                    {shownDescription(role)}
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex flex-wrap gap-1">
                      {role.permissions.slice(0, 5).map((p) => (
                        <Badge key={p}>{p}</Badge>
                      ))}
                      {role.permissions.length > 5 && <Badge>+{role.permissions.length - 5}</Badge>}
                      {role.permissions.length === 0 && (
                        <span className="text-xs text-fg-neutral-subtle">{tr('adminRoles.noPerms', 'No permissions')}</span>
                      )}
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    {role.is_system ? (
                      <Badge tone="informative" icon={<Shield />}>{tr('adminRoles.system', 'System')}</Badge>
                    ) : (
                      <span className="text-xs text-fg-neutral-muted">{tr('adminRoles.custom', 'Custom')}</span>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-1">
                      <IconButton
                        data-testid={`role-edit-${role.name}`}
                        aria-label={tr('adminRoles.edit', 'Edit')}
                        onClick={() => openEdit(role)}
                        title={tr('adminRoles.edit', 'Edit')}
                        icon={<Pencil className="w-3.5 h-3.5" />}
                      />
                      {!role.is_system && (
                        <IconButton
                          data-testid={`role-delete-${role.name}`}
                          aria-label={tr('adminRoles.delete', 'Delete')}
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
                          title={tr('adminRoles.delete', 'Delete')}
                          icon={<Trash2 className="w-3.5 h-3.5" />}
                        />
                      )}
                    </div>
                  </td>
                </tr>
                )
              })}
              {roles.length === 0 && <TableEmptyRow colSpan={ROLE_COLUMNS} resource="admin-roles" error={rolesError} onRetry={() => void readRolesAgain()} />}
              {roles.length > 0 && found.length === 0 && <TableEmptyRow colSpan={ROLE_COLUMNS} resource="admin-roles" searching />}
            </TableBody>
            <TableFillerRows count={rowsPerPage - shown.rows.length} columnCount={ROLE_COLUMNS} />
          </Table>
          </div>
          <ListPager columnsId="admin/roles" currentPage={shown.page} totalPages={shown.pages} total={found.length} rowsPerPage={rowsPerPage} onPageChange={setPage} testId="roles-pager" />
        </Card>
      )}

      {/* Role users modal */}
      {usersRole && (
        <Dialog
          onClose={() => setUsersRole(null)}
          body="scroll"
          icon={<span className="flex h-9 w-9 shrink-0 items-center justify-center self-center rounded-full bg-bg-neutral-weak"><Users className="h-5 w-5 text-fg-neutral-muted" /></span>}
          size="mdl"
          title={<span className="break-all">{usersRole.name}</span>}
          subtitle={
            <>
              <span className="block">
                {tr('adminRoles.usersWithRole', 'Users with this global (account-level) role')}
                {membersKnown && <span className="ml-2">({roleMembers.length})</span>}
              </span>
              <span className="mt-0.5 block text-xs">
                {tr(
                  'adminRoles.usersWithRoleNote',
                  'This counts the global role only. Per-cluster access (Read/Write on a cluster) is granted separately in cluster access.',
                )}
              </span>
            </>
          }
          footer={
            <ActionButton size="small" className="hit-area-40" onClick={() => setUsersRole(null)}>
              {tr('adminRoles.closeUsers', 'Close')}
            </ActionButton>
          }
        >
          {usersUnread ? (
            <ReadFailed error={usersError} onRetry={() => void readUsersAgain()} data-testid="role-members-failed" />
          ) : usersLoading ? (
            <LoadingSection size={24} testId="role-members-loading" />
          ) : roleMembers.length === 0 ? (
            <ResultSection size="small" title={tr('adminRoles.noUsers', 'No users assigned to this role.')} />
          ) : (
            <Table size="dense" className="!text-sm leading-4 [&_tr>*]:py-2.5 [&_tr>*:first-child]:pl-0 [&_tr>*:last-child]:pr-0">
              <TableHead sticky>
                <tr>
                  <Th>{tr('adminRoles.col.userName', 'Name')}</Th>
                  <Th>{tr('adminRoles.col.userEmail', 'Email')}</Th>
                  <Th>{tr('adminRoles.col.userTeam', 'Team')}</Th>
                </tr>
              </TableHead>
              <TableBody divided={false}>
                {roleMembers.map((u) => (
                  <tr key={u.id} className="border-t border-stroke-neutral-muted text-fg-neutral">
                    <Td><span className="flex items-center gap-2"><Avatar letter={u.name} size={24} />{u.name}</span></Td>
                    <Td className="text-fg-neutral-muted">{u.email ?? '-'}</Td>
                    <Td className="text-fg-neutral-subtle">{u.team ?? '-'}</Td>
                  </tr>
                ))}
              </TableBody>
            </Table>
          )}
        </Dialog>
      )}

      {/* Create / Edit Modal */}
      {isModalOpen && (
        <Dialog
          size="lg"
          body="fill"
          testId="role-dialog"
          icon={
            <span className="flex h-9 w-9 shrink-0 items-center justify-center self-center rounded-full bg-bg-neutral-weak"><Shield className="h-5 w-5 text-fg-neutral-muted" /></span>
          }
          title={editingRole ? tr('adminRoles.editTitle', 'Edit Role') : tr('adminRoles.createTitle', 'Create Role')}
          subtitle={editingRole?.is_system
            ? tr('adminRoles.systemNote', 'System role: name and permissions are fixed; only the description can change')
            : tr('adminRoles.customNote', 'Select permissions for this role (only ones you hold yourself)')}
          onClose={closeModal}
          busy={isSaving}
          footerStart={<span className="text-xs text-fg-neutral-subtle">{tr('adminRoles.selectedCount', '{{count}} permissions selected', { count: formPerms.size })}</span>}
          footer={
            <>
              <ActionButton size="small" className="hit-area-40" onClick={closeModal} disabled={isSaving}>
                {tr('adminRoles.cancel', 'Cancel')}
              </ActionButton>
              <ActionButton size="small" variant="brandSolid" data-testid="role-save" loading={isSaving} onClick={handleSubmit} disabled={isSaving || !!nameTaken} prefixIcon={<Check className="w-4 h-4" />}>
                {editingRole
                  ? tr('adminRoles.save', 'Save')
                  : tr('adminRoles.createBtn', 'Create')}
              </ActionButton>
            </>
          }
        >
            {/* Form fields */}
            <div className="grid grid-cols-2 gap-4 mb-5">
              <div>
                <Field
                  label={tr('adminRoles.form.name', 'Role name')}
                  announce
                  problemKey={nameProblem?.press}
                  problemTestId="role-name-problem"
                  problem={nameProblem ? (nameProblem.blank
                    ? tr('adminRoles.nameBlank', 'Enter a role name: spaces alone are not one.')
                    : tr('adminRoles.nameRequired', 'Enter a role name.')) : undefined}
                >
                  {(ids) => (
                    <TextField
                      {...ids}
                      ref={nameRef}
                      value={formName}
                      maxLength={NAME_MAX}
                      onChange={(e) => {
                        setFormName(e.target.value)
                        if (e.target.value.trim()) setNameProblem(null)
                      }}
                      disabled={editingRole?.is_system}
                      className="w-full"
                      placeholder={tr('adminRoles.form.namePh', 'e.g. InfraManager')}
                    />
                  )}
                </Field>
                {nameTaken && (
                  <p role="alert" data-testid="role-name-taken" className="mt-1 text-t1 text-fg-critical">
                    {takenText(nameTaken, formName)}
                  </p>
                )}
              </div>
              <Field label={tr('adminRoles.form.desc', 'Description')}>
                {(ids) => (
                  <TextField
                    {...ids}
                    value={formDesc}
                    onChange={(e) => setFormDesc(e.target.value)}
                    className="w-full"
                    placeholder={tr('adminRoles.form.descPh', 'e.g. Infrastructure team lead')}
                  />
                )}
              </Field>
            </div>

            {!editingRole?.is_system && customRoleGroup(formName) && (
              <p data-testid="role-group-hint" className="-mt-2 mb-5 text-xs text-fg-neutral-muted">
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
              <p data-testid="role-session-notice" className="-mt-2 mb-5 text-xs text-fg-warning-contrast">
                {tr(
                  'adminRoles.sessionNotice',
                  'Saving this ends the sessions and API key tokens of the people holding this role, so they sign in again. You too, if you hold it.',
                )}
              </p>
            )}

            {!editingRole?.is_system && roleReadsNoList(formPerms) && (
              <p data-testid="role-no-list-hint" className="-mt-2 mb-5 text-xs text-fg-warning-contrast">
                {tr(
                  'adminRoles.noListHint',
                  'As it stands this role\'s screens read no list. Choose resource.objects.read (lists and details) or resource.*.read.',
                )}
              </p>
            )}

            {/* Permission grid */}
            <div className="flex-1 min-h-0 overflow-y-auto space-y-4 pr-1">
              {permCatalog.length === 0 && permError && (
                <ReadFailed error={permError} onRetry={() => void readPermsAgain()} data-testid="role-permissions-failed" />
              )}
              {permCatalog.map((cat) => (
                <div key={cat.category}>
                  <Divider className="mb-4" />
                  <h3 className="text-subsection-title text-fg-neutral mb-3">{tr(`adminRoles.catalog.category.${i18nKey(cat.category)}`, cat.category)}</h3>
                  {cat.category === 'Menu' && (
                    <p data-testid="role-menu-note" className="-mt-2 mb-3 text-t1 text-fg-neutral-subtle">
                      {tr('adminRoles.menuNote', "Hides the group in the sidebar. Its screens and the AI's reads stay open: the permissions below and the cluster decide those.")}
                    </p>
                  )}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2">
                    {cat.permissions.map((p) => (
                      <Checkbox
                        key={p.key}
                        checked={formPerms.has(p.key)}
                        onCheckedChange={() => togglePerm(p.key)}
                        disabled={editingRole?.is_system}
                        label={
                          <>
                            <span className="text-xs font-mono text-fg-neutral break-all">{p.key}</span>
                            <span className="ml-2 text-t1 text-fg-neutral-subtle">{tr(`adminRoles.catalog.permission.${i18nKey(p.key)}`, p.description)}</span>
                          </>
                        }
                      />
                    ))}
                  </div>
                </div>
              ))}
            </div>

            {/* Error */}
            {formError && (
              <Callout tone="critical" className="mt-4">
                {formError}
              </Callout>
            )}

        </Dialog>
      )}
      {reconfirm.dialog}
    </PageShell>
  )
}
