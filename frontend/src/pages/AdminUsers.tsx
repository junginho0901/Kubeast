import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, Member, type BulkCreateAnswer } from '@/services/api'
import { ChevronDown, Clock, Copy, Download, KeyRound, Lock, Plus, RotateCcw, Trash2, Unlock, Upload } from '@/components/ui/icons'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ActionButton } from '@/components/ui/ActionButton'
import { Box } from '@/components/ui/Box'
import { Callout } from '@/components/ui/Callout'
import { Badge } from '@/components/ui/Badge'
import { Card } from '@/components/ui/Card'
import { Checkbox } from '@/components/ui/Checkbox'
import { Dialog } from '@/components/ui/Dialog'
import { EditorFrame } from '@/components/ui/EditorFrame'
import FilePicker from '@/components/ui/FilePicker'
import { LinkButton } from '@/components/ui/LinkButton'
import { Menu, MenuItem } from '@/components/ui/Menu'
import { NotificationBadge } from '@/components/ui/NotificationBadge'
import { PageHead } from '@/components/ui/PageHead'
import PageShell from '@/components/ui/PageShell'
import { ResultSection } from '@/components/ui/ResultSection'
import { SearchInput } from '@/components/ui/SearchInput'
import { Table, TableBody, TableFillerRows, TableHead, Th, Td, TableSkeletonRows } from '@/components/ui/Table'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import { ListPager } from '@/components/ui/TablePagination'
import { usePagination } from '@/components/resource-detail/usePagination'
import { useTranslation } from 'react-i18next'
import { usePermission } from '@/hooks/usePermission'
import { useAdaptiveTable } from '@/hooks/useAdaptiveTable'
import { formatTime } from '@/utils/time'
import { pageOf } from '@/utils/listPages'
import { useAdminUserData } from './admin-users/useAdminUserData'
import { ReauthModal } from './admin-users/ReauthModal'
import { useReconfirm } from '@/hooks/useReconfirm'
import { keepForReauth, takeKept } from '@/services/identityConfirm'
import { heldPerson } from '@/services/personStorage'
import { CreateUserModal } from './admin-users/CreateUserModal'
import { useConfirm } from '@/services/confirm'
import { logoutSession } from '@/services/auth'
import { useNavigate } from 'react-router-dom'
import { UserDetailModal } from './admin-users/UserDetailModal'
import { resetRefusal, userActionRefusal } from './admin-users/lastAdmin'
import { adminsLeftNotice, MUST_CHANGE_BY_DEFAULT, resetResultNotice, tempPasswordBadge } from './admin-users/tempPassword'
import { bulkRoleFailures, bulkRoleFailureText, readBulkRoleAnswer } from './admin-users/bulkRole'
import { BULK_CSV_HEADER, bulkCreateFailureRows, bulkCreateFailures, bulkCreateSummary, bulkCsvTemplate, exampleBulkPassword, parseBulkCsv, readBulkCreateAnswer, type ParsedBulkCsv } from './admin-users/bulkCreate'
import { failureText } from '@/utils/failureText'
import { copyText } from '@/utils/clipboard'
import { allPendingSelected, pendingAccountName, toggleAllFound, toggleAllPending as toggleAllPendingIds, toggleOnePending } from './admin-users/pendingSelection'
import { ownLevelChangeAsksSignIn } from './admin-users/ownLevel'
import { passwordResetOffered } from './admin-users/passwordReset'
import { usersMatching } from './admin/adminListSearch'
import { announceCreated, announceDeleted, announceDone, clearDone } from '@/services/createdNoticeStore'
import { RefreshFailure } from '@/components/RefreshFailure'
import { sortHeaderProps } from '@/components/sortHeaderProps'
import { Avatar } from '@/components/ui/Avatar'

const USER_COLUMNS = 6

export default function AdminUsers() {
  const queryClient = useQueryClient()
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, options?: Record<string, any>) =>
    t(key, { defaultValue: fallback, ...options })
  const confirm = useConfirm()
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [roleDrafts, setRoleDrafts] = useState<Record<string, number>>({})
  const [openRoleDropdownUserId, setOpenRoleDropdownUserId] = useState<string | null>(null)
  const closeRoleDropdown = useCallback(() => setOpenRoleDropdownUserId(null), [])
  // the open row's role button: the menu is placed by it
  const roleAnchorRef = useRef<HTMLButtonElement | null>(null)
  const [reauthModalOpen, setReauthModalOpen] = useState(false)
  const [createModalOpen, setCreateModalOpen] = useState(false)
  const [newUser, setNewUser] = useState({ name: '', email: '', password: '', role_id: 0, team: '', must_change_password: MUST_CHANGE_BY_DEFAULT })

  // Pending modal
  const [pendingModalOpen, setPendingModalOpen] = useState(false)
  const [pendingSelectedIds, setPendingSelectedIds] = useState<Set<string>>(new Set())
  const [pendingSearch, setPendingSearch] = useState('')

  // Bulk upload
  const [bulkUploadModalOpen, setBulkUploadModalOpen] = useState(false)
  const [bulkUploadResult, setBulkUploadResult] = useState<(BulkCreateAnswer & { total: number; error?: string }) | null>(null)

  // Sorting
  type SortKey = 'name' | 'email' | 'team' | 'role' | null
  type SortDir = 'asc' | 'desc'
  const [sortKey, setSortKey] = useState<SortKey>(null)
  const [sortDir, setSortDir] = useState<SortDir>('asc')

  // User detail modal
  const [detailUserId, setDetailUserId] = useState<string | null>(null)
  const [detailEditing, setDetailEditing] = useState(false)
  const [detailDraft, setDetailDraft] = useState<{ name: string; team: string; role_id: number }>({
    name: '', team: '', role_id: 0,
  })
  const [detailError, setDetailError] = useState<string | null>(null)
  const { has: hasPerm } = usePermission()
  const canEditUsers = hasPerm('admin.users.update')

  const { teamOptions, roles, rolesError, rolesReading, readRolesAgain, me, users, isLoading, isError, error: usersError, readAgainFailed: usersReadAgainFailed } = useAdminUserData({ reauthModalOpen })

  // making a way into an account or handing out an admin permission may ask who the person is again
  const reconfirm = useReconfirm()
  const createSentAgain = useRef(false)
  // back from the identity provider: what was chosen is there again; passwords and a file are asked for anew
  useEffect(() => {
    const person = heldPerson()
    const created = takeKept(person, 'adminCreateUser')
    if (created) {
      setNewUser({
        name: String(created.name ?? ''), email: String(created.email ?? ''), password: '', role_id: Number(created.role_id) || 0,
        team: String(created.team ?? ''), must_change_password: created.must_change_password !== false,
      })
      setCreateModalOpen(true)
    }
    const edited = takeKept(person, 'adminUserEdit')
    if (edited) {
      setDetailUserId(String(edited.userId ?? ''))
      setDetailDraft({ name: String(edited.name ?? ''), team: String(edited.team ?? ''), role_id: Number(edited.role_id) || 0 })
      setDetailEditing(true)
    }
    const pending = takeKept(person, 'adminPending')
    if (pending) {
      setPendingSelectedIds(new Set(Array.isArray(pending.ids) ? pending.ids.map(String) : []))
      setPendingModalOpen(true)
    }
    if (takeKept(person, 'adminBulkUpload')) setBulkUploadModalOpen(true)
  }, [])

  // A row action the server refuses says why: e.g. an account that holds more than this admin.
  const [actionError, setActionError] = useState<string | null>(null)
  const showActionError = (err: any) =>
    setActionError(userActionRefusal(err, tr, tr('adminUsers.actionFailed', 'The action failed. Try again in a moment.')))

  const userLabel = (id: string, newName?: string) => {
    const u = users?.find((x) => x.id === id)
    return u ? `${newName ?? u.name} (${u.email})` : id
  }
  const updateRoleMutation = useMutation({
    mutationFn: ({ userId, roleId }: { userId: string; roleId: number; sentAgain?: boolean }) => api.adminUpdateUserRole(userId, roleId),
    onMutate: () => { setActionError(null); clearDone() },
    onSuccess: (_data, vars) => {
      const roleName = roles.find((r) => r.id === vars.roleId)?.name
      if (ownLevelChangeAsksSignIn(me?.id, vars.userId, roleName)) {
        setReauthModalOpen(true)
        return
      }
      queryClient.invalidateQueries({ queryKey: ['admin-users'] })
      queryClient.invalidateQueries({ queryKey: ['me'] })
      announceDone(window.location.pathname, 'adminUsers.roleChanged', 'Role of {{user}}: {{role}}', { user: userLabel(vars.userId), role: roleName ?? vars.roleId })
    },
    onError: (err, vars) => {
      if (!reconfirm.ask(err, vars.sentAgain, () => updateRoleMutation.mutate({ ...vars, sentAgain: true }))) showActionError(err)
      setRoleDrafts((prev) => {
        const next = { ...prev }
        delete next[vars.userId]
        return next
      })
    },
  })

  const bulkUpdateRoleMutation = useMutation({
    mutationFn: async ({ userIds, roleId }: { userIds: string[]; roleId: number; sentAgain?: boolean }) => readBulkRoleAnswer(await api.adminBulkUpdateRole(userIds, roleId)),
    onMutate: () => { setActionError(null); clearDone() },
    onSuccess: ({ failed }, vars) => {
      queryClient.invalidateQueries({ queryKey: ['admin-users'] })
      if (failed.length > 0) {
        // The window stays with the accounts that are left, so what happened is on screen and they can be tried again.
        setActionError(bulkRoleFailureText(t, vars.userIds.length, failed))
        setPendingSelectedIds(new Set(failed.filter((f) => f.reason === 'failed').map((f) => f.user_id)))
        return
      }
      setPendingSelectedIds(new Set())
      setPendingModalOpen(false)
      announceDone(window.location.pathname, 'adminUsers.bulkRoleChanged', 'Role of {{count}} account(s): {{role}}', { count: vars.userIds.length, role: roles.find((x) => x.id === vars.roleId)?.name ?? vars.roleId })
    },
    onError: (err, vars) => {
      if (reconfirm.ask(err, vars.sentAgain, () => bulkUpdateRoleMutation.mutate({ ...vars, sentAgain: true }),
        () => keepForReauth(heldPerson(), 'adminPending', { ids: vars.userIds }))) return
      const failed = bulkRoleFailures(err)
      if (failed.length > 0) setActionError(bulkRoleFailureText(t, vars.userIds.length, failed))
      else showActionError(err)
    },
  })

  // 비번 재발급 결과 (1회용 평문) — 모달로 한 번 보여주고 닫히면 잊어버림
  const [resetResult, setResetResult] = useState<{ targetLabel: string; password: string; self: boolean; expiresAt?: string; adminsLeft: number | undefined; latestSSO?: string } | null>(null)
  const [resetCopied, setResetCopied] = useState(false)
  // the password is shown only this once: a refused copy says so and stays
  const [resetCopyFailed, setResetCopyFailed] = useState(false)
  const navigate = useNavigate()
  // One's own reset: the server kept this session so the window could show the password; closing it signs out
  // to the login page, where the new password signs in.
  const closeResetResult = () => {
    const self = resetResult?.self
    setResetResult(null)
    if (self) {
      // The server issued this sign-in only to show the window; closing it signs the person out on purpose.
      void logoutSession({ asked: true })
      queryClient.clear()
      navigate('/login')
    }
  }

  // Dormant accounts: "sweep now" appears when the sweeper is on; the lock
  // badge and the unlock button show for any locked account either way.
  const { data: dormantConfig } = useQuery({ queryKey: ['dormant-accounts', 'config'], queryFn: api.getDormantAccountsConfig, staleTime: 60_000, retry: false })
  const [sweepMessage, setSweepMessage] = useState<string | null>(null)
  const sweepMutation = useMutation({
    mutationFn: () => api.adminDormantSweep(),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['admin-users'] })
      setSweepMessage(tr('adminUsers.sweepDone', 'Swept accounts and locked {{count}}.', { count: res.locked }))
    },
    onError: (err) => setSweepMessage(tr('adminUsers.sweepFailed', 'The sweep failed: {{reason}}', { reason: failureText(err) })),
  })
  const unlockMutation = useMutation({
    mutationFn: ({ userId }: { userId: string; sentAgain?: boolean }) => api.adminUnlockUser(userId),
    onMutate: () => { setActionError(null); clearDone() },
    onSuccess: (_data, vars) => {
      queryClient.invalidateQueries({ queryKey: ['admin-users'] })
      announceDone(window.location.pathname, 'adminUsers.unlocked', 'Unlocked {{user}}', { user: userLabel(vars.userId) })
    },
    onError: (err, vars) => {
      if (!reconfirm.ask(err, vars.sentAgain, () => unlockMutation.mutate({ ...vars, sentAgain: true }))) showActionError(err)
    },
  })
  const isLocked = (u: Member) => !!u.dormant_locked_at || (!!u.locked_until && new Date(u.locked_until).getTime() > Date.now())

  const resetPasswordMutation = useMutation({
    mutationFn: ({ userId, targetLabel }: { userId: string; targetLabel: string; sentAgain?: boolean }) =>
      api.adminResetUserPassword(userId).then((res) => ({ res, targetLabel })),
    onMutate: () => setActionError(null),
    onSuccess: ({ res, targetLabel }, { userId }) => {
      queryClient.invalidateQueries({ queryKey: ['admin-users'] })
      setResetCopied(false)
      setResetCopyFailed(false)
      setResetResult({ targetLabel, password: res.temporary_password, self: !!me?.id && userId === me.id,
        expiresAt: res.temp_password_expires_at, adminsLeft: res.remaining_admins, latestSSO: res.latest_admin_sso_login_at })
    },
    onError: (err: any, vars) => {
      if (reconfirm.ask(err, vars.sentAgain, () => resetPasswordMutation.mutate({ ...vars, sentAgain: true }))) return
      setActionError(resetRefusal(err, t, vars.userId === me?.id, failureText(err)))
    },
  })

  const deleteUserMutation = useMutation({
    mutationFn: ({ userId }: { userId: string }) => api.adminDeleteUser(userId),
    onMutate: () => setActionError(null),
    onSuccess: (_data, vars) => {
      queryClient.invalidateQueries({ queryKey: ['admin-users'] })
      announceDeleted(window.location.pathname, { kind: 'User', name: userLabel(vars.userId) })
    },
    onError: showActionError,
  })

  const createUserMutation = useMutation({
    mutationFn: () => api.adminCreateUser({
      name: newUser.name,
      email: newUser.email,
      password: newUser.password,
      role_id: newUser.role_id,
      team: newUser.team || undefined,
      must_change_password: newUser.must_change_password,
    }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin-users'] })
      setCreateModalOpen(false)
      // the new account may sit on another page of the list: the line at the top of the page names it
      announceCreated(window.location.pathname, [{ kind: 'User', name: `${newUser.name} (${newUser.email})` }])
      setNewUser({ name: '', email: '', password: '', role_id: 0, team: '', must_change_password: MUST_CHANGE_BY_DEFAULT })
      createSentAgain.current = false
    },
    onError: (err: unknown) => {
      const sentAgain = createSentAgain.current
      createSentAgain.current = false
      reconfirm.ask(err, sentAgain,
        () => {
          createSentAgain.current = true
          createUserMutation.mutate()
        },
        () => keepForReauth(heldPerson(), 'adminCreateUser', {
          name: newUser.name, email: newUser.email, role_id: newUser.role_id, team: newUser.team, must_change_password: newUser.must_change_password,
        }),
        () => createUserMutation.reset())
    },
  })

  // ticked by default, as the form that creates one account
  const [bulkMustChange, setBulkMustChange] = useState(MUST_CHANGE_BY_DEFAULT)
  const bulkCreateMutation = useMutation({
    mutationFn: ({ users }: ParsedBulkCsv & { sentAgain?: boolean }) => api.adminBulkCreateUsers(users.map((u) => ({ ...u, must_change_password: bulkMustChange }))),
    onSuccess: (result, { users, failed }) => {
      queryClient.invalidateQueries({ queryKey: ['admin-users'] })
      const answer = readBulkCreateAnswer(result)
      setBulkUploadResult({ created: answer.created, failed: [...failed, ...answer.failed], total: users.length + failed.length })
    },
    onError: (err: any, parsed) => {
      const { users, failed } = parsed
      if (reconfirm.ask(err, parsed.sentAgain, () => bulkCreateMutation.mutate({ ...parsed, sentAgain: true }),
        () => keepForReauth(heldPerson(), 'adminBulkUpload', {}))) return
      queryClient.invalidateQueries({ queryKey: ['admin-users'] })
      const leftOut = bulkCreateFailures(err)
      setBulkUploadResult({
        created: [],
        failed: [...failed, ...leftOut],
        total: users.length + failed.length,
        error: leftOut.length > 0 ? undefined : err?.response?.data?.detail || err?.message || tr('adminUsers.actionFailed', 'The action failed. Try again in a moment.'),
      })
    },
  })

  const updateUserMutation = useMutation({
    onMutate: () => clearDone(),
    mutationFn: ({ userId, payload }: { userId: string; payload: { name?: string; team?: string; role_id?: number }; sentAgain?: boolean }) =>
      api.adminUpdateUser(userId, payload),
    onSuccess: (_data, vars) => {
      const newRoleName = vars.payload.role_id != null
        ? roles.find((r) => r.id === vars.payload.role_id)?.name
        : undefined
      if (newRoleName && ownLevelChangeAsksSignIn(me?.id, vars.userId, newRoleName)) {
        setReauthModalOpen(true)
        setDetailUserId(null)
        setDetailEditing(false)
        return
      }
      queryClient.invalidateQueries({ queryKey: ['admin-users'] })
      queryClient.invalidateQueries({ queryKey: ['me'] })
      setDetailEditing(false)
      setDetailError(null)
      announceDone(window.location.pathname, 'adminUsers.userSaved', 'Saved {{user}}', { user: userLabel(vars.userId, vars.payload.name) })
    },
    onError: (err: any, vars) => {
      if (reconfirm.ask(err, vars.sentAgain, () => updateUserMutation.mutate({ ...vars, sentAgain: true }),
        () => keepForReauth(heldPerson(), 'adminUserEdit', { userId: vars.userId, ...detailDraft }))) return
      // The server answers {detail}: e.g. a permission-ceiling refusal.
      setDetailError(userActionRefusal(err, tr, tr('adminUsers.updateFailed', 'Could not update the user. Try again in a moment.')))
    },
  })

  const openDetail = (u: Member) => {
    setDetailUserId(u.id)
    setDetailEditing(false)
    setDetailError(null)
    setDetailDraft({
      name: u.name,
      team: u.team ?? '',
      role_id: u.role?.id ?? 0,
    })
  }

  const closeDetail = () => {
    setDetailUserId(null)
    setDetailEditing(false)
    setDetailError(null)
  }

  const rows: Member[] = useMemo(() => (Array.isArray(users) ? users : []), [users])

  const sortedRows = useMemo(() => {
    if (!sortKey) return rows
    const list = [...rows]
    const getValue = (u: Member): string => {
      switch (sortKey) {
        case 'name': return (u.name ?? '').toLowerCase()
        case 'email': return (u.email ?? '').toLowerCase()
        case 'team': return (u.team ?? '').toLowerCase()
        case 'role': return (u.role?.name ?? '').toLowerCase()
        default: return ''
      }
    }
    list.sort((a, b) => {
      const av = getValue(a)
      const bv = getValue(b)
      if (av === bv) return 0
      const cmp = av < bv ? -1 : 1
      return sortDir === 'asc' ? cmp : -cmp
    })
    return list
  }, [rows, sortKey, sortDir])

  const query = search.trim().toLowerCase()
  const filteredRows = useMemo(
    () => (query
      ? usersMatching(sortedRows, query)
      : sortedRows),
    [sortedRows, query],
  )
  // the table takes the screen's height left; its rows per page are what fits (or the footer's fixed choice)
  const { containerRef, bodyRef, theadRef, firstRowRef, rowsPerPage } = useAdaptiveTable({ recalculationKey: `${isLoading}:${filteredRows.length}` })
  const { rows: pagedRows, page: currentPage, pages: pageCount } = pageOf(filteredRows, page, rowsPerPage)
  // the built-in Pending by its exact name, as auth-service reads it (a custom role spelled otherwise is not it)
  const pendingRows = useMemo(() => rows.filter((u) => u.role?.name === 'Pending'), [rows])
  const pendingIds = useMemo(() => pendingRows.map((u) => u.id), [pendingRows])
  // the window's search reads every pending account, not only the page shown
  const pendingFound = useMemo(() => usersMatching(pendingRows, pendingSearch), [pendingRows, pendingSearch])
  const pendingFoundIds = useMemo(() => pendingFound.map((u) => u.id), [pendingFound])
  const pendingSearching = pendingSearch.trim() !== ''
  // the Pending window pages its accounts as a drawer's table does; the choice is kept by id across its pages
  const { items: pendingPageRows, nav: pendingNav } = usePagination(pendingFound, 10)
  // a bulk upload's rows that were not created (up to the server's 100 a request), ten at a time
  const bulkFailureLines = useMemo(() => (bulkUploadResult ? bulkCreateFailureRows(t, bulkUploadResult.failed) : []), [bulkUploadResult, t])
  const { items: bulkFailureRows, nav: bulkFailureNav } = usePagination(bulkFailureLines, 10)

  if (isLoading) {
    return <Card className="overflow-hidden"><Table><TableBody divided={false}><TableSkeletonRows columns={6} label={tr('adminUsers.loading', 'Loading…')} /></TableBody></Table></Card>
  }

  // a read again that fails while the users are held keeps them: the failure line under the header says it
  if (isError && !users) {
    return <ResultSection size="large" tone="critical" data-testid="users-read-failed" title={tr('common.readFailed', 'Could not read the list: {{reason}}', { reason: failureText(usersError) })} />
  }

  const isBlocked = reauthModalOpen

  const handleSort = (key: NonNullable<SortKey>) => {
    if (sortKey !== key) {
      setSortKey(key)
      setSortDir('asc')
      return
    }
    if (sortDir === 'asc') {
      setSortDir('desc')
      return
    }
    setSortKey(null)
  }

  const sortHead = sortHeaderProps(sortKey, sortDir, handleSort)
  const downloadCsvTemplate = () => {
    const bom = '\uFEFF'
    const template = bulkCsvTemplate(teamOptions.map((o) => o.name), roles, exampleBulkPassword())
    const blob = new Blob([bom + template], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = 'user_template.csv'
    a.click()
    URL.revokeObjectURL(url)
  }

  const handleFileUpload = (file: File) => {
    const reader = new FileReader()
    reader.onload = (ev) => {
      const text = ev.target?.result as string
      if (!text) return
      const parsed = parseBulkCsv(text, roles)
      if (parsed.users.length > 0) {
        bulkCreateMutation.mutate(parsed)
      } else if (parsed.failed.length > 0) {
        setBulkUploadResult({ created: [], failed: parsed.failed, total: parsed.failed.length })
      }
    }
    reader.readAsText(file)
  }

  const togglePendingSelect = (id: string) => setPendingSelectedIds((prev) => toggleOnePending(prev, id))
  // every pending account, on every page of the window — or, with text in its search, every account it finds
  const toggleAllPending = () => setPendingSelectedIds((prev) => (pendingSearching ? toggleAllFound(prev, pendingFoundIds) : toggleAllPendingIds(prev, pendingIds)))
  const selectAllLabel = pendingSearching
    ? tr('adminUsers.bulk.selectAllFound', 'Select all {{count}} pending users the search finds, on every page', { count: pendingFoundIds.length })
    : tr('adminUsers.bulk.selectAllPages', 'Select all {{count}} pending users, on every page', { count: pendingIds.length })

  const handlePendingBulkApprove = (roleName: string) => {
    // every account chosen, on any page; one gone meanwhile is sent too, so the answer names it
    const ids = Array.from(pendingSelectedIds)
    if (ids.length === 0) return
    const matchedRole = roles.find((r) => r.name === roleName)
    if (!matchedRole) return
    bulkUpdateRoleMutation.mutate({ userIds: ids, roleId: matchedRole.id })
  }

  return (
    <PageShell className="h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))]">
      <PageHead
        className="items-start shrink-0"
        title={tr('adminUsers.title', 'User Management')}
        description={
          <>
            {tr('adminUsers.subtitle', 'Change account levels (Pending, Member, Admin). Read and Write are granted per cluster.')}
            {sweepMessage && (
              <span className="mt-2 block text-fg-neutral" data-testid="dormant-sweep-result">{sweepMessage}</span>
            )}
          </>
        }
        actions={
          <>
            {pendingRows.length > 0 && (
              <ActionButton
                hcPrimary
                onClick={() => { setPendingSelectedIds(new Set()); setPendingSearch(''); setPendingModalOpen(true) }}
                prefixIcon={<Clock className="w-4 h-4" />}
              >
                {tr('adminUsers.pendingBtn', 'Pending')}
                <NotificationBadge tone="pending" count={pendingRows.length} />
              </ActionButton>
            )}
            {dormantConfig?.enabled && (
              <ActionButton
                hcPrimary
                loading={sweepMutation.isPending}
                onClick={async () => {
                  // it locks accounts at once: say what it does and to whom before it runs
                  const ok = await confirm({
                    title: tr('adminUsers.sweepConfirmTitle', 'Sweep dormant accounts now'),
                    message: tr('adminUsers.sweepConfirm', 'Lock every account with no sign-in or API key use for {{days}} days now? A locked account signs in again only after an admin unlocks it.', { days: dormantConfig.days }),
                    confirmLabel: tr('adminUsers.sweepDormant', 'Sweep dormant now'),
                    danger: true,
                  })
                  if (ok) sweepMutation.mutate()
                }}
                disabled={sweepMutation.isPending}
                data-testid="dormant-sweep-now"
                title={tr('adminUsers.sweepTitle', 'Lock accounts with no sign-in or API key use for {{days}} days (runs daily on its own)', { days: dormantConfig.days })}
                prefixIcon={<Lock className="w-4 h-4" />}
              >
                {tr('adminUsers.sweepDormant', 'Sweep dormant now')}
              </ActionButton>
            )}
            <ActionButton hcPrimary onClick={() => { setBulkUploadResult(null); setBulkUploadModalOpen(true) }} prefixIcon={<Upload className="w-4 h-4" />}>
              {tr('adminUsers.bulkUpload', 'Bulk upload')}
            </ActionButton>
            <ActionButton variant="brandSolid" onClick={() => setCreateModalOpen(true)} prefixIcon={<Plus className="w-4 h-4" />}>
              {tr('adminUsers.createUser', 'Add user')}
            </ActionButton>
          </>
        }
      />

      {actionError && (
        <Callout tone="critical" className="shrink-0" role="alert" data-testid="admin-users-action-error">
          {actionError}
        </Callout>
      )}
      {/* an account just added: named here, inside the page's height, until closed or another page opens */}
      <RefreshFailure failure={usersReadAgainFailed} />

      <SearchInput size="small"
        className="shrink-0"
        value={search}
        onValueChange={(v) => { setSearch(v); setPage(1) }}
        placeholder={tr('adminUsers.searchPlaceholder', 'Search by name, email or team…')}
        aria-label={tr('adminUsers.searchPlaceholder', 'Search by name, email or team…')}
        data-testid="admin-users-search"
      />

      <Card ref={containerRef} fill className="overflow-hidden">
        <div ref={bodyRef} className="overflow-x-auto flex-1 min-h-0">
        <Table>
          <TableHead ref={theadRef}>
            <tr>
              {(['name', 'email', 'team', 'role'] as const).map((key) => (
                <Th key={key} className="select-none" {...sortHead(key)} sort={sortKey === key && sortDir}>
                  {{
                    name: tr('adminUsers.table.name', 'Name'),
                    email: tr('adminUsers.table.email', 'Email'),
                    team: tr('adminUsers.table.team', 'Team'),
                    role: tr('adminUsers.table.role', 'Role'),
                  }[key]}
                </Th>
              ))}
              <Th>{tr('adminUsers.table.password', 'Password')}</Th>
              <Th>{tr('adminUsers.table.delete', 'Delete')}</Th>
            </tr>
          </TableHead>
          <TableBody divided={false}>
            {pagedRows.map((u, idx) => {
              const isUpdating = updateRoleMutation.isPending && updateRoleMutation.variables?.userId === u.id
              const isResetting = resetPasswordMutation.isPending && resetPasswordMutation.variables?.userId === u.id
              const isDeleting = deleteUserMutation.isPending && deleteUserMutation.variables?.userId === u.id
              const userRoleId = u.role?.id ?? 0
              const currentRoleId = roleDrafts[u.id] ?? userRoleId
              const currentRoleName = roles.find((r) => r.id === currentRoleId)?.name ?? u.role?.name ?? 'unknown'
              const isOpen = openRoleDropdownUserId === u.id
              const isSelf = !!me?.id && me.id === u.id
              const isPending = currentRoleName === 'Pending'
              return (
                <tr
                  key={u.id}
                  data-testid={`user-row-${u.email ?? u.id}`}
                  ref={idx === 0 ? firstRowRef : undefined}
                  className={`border-t border-stroke-neutral-subtle text-fg-neutral ${isPending ? 'bg-bg-warning-deep/10' : ''}`}
                >
                  <td className="px-4 py-3">
                    <Avatar letter={u.name} size={24} className="mr-2 align-middle" />
                    <LinkButton
                      tone="neutral"
                      data-testid={`user-detail-${u.email ?? u.id}`}
                      onClick={() => openDetail(u)}
                      className="text-fg-neutral text-left"
                      title={tr('adminUsers.viewDetail', 'View details')}
                    >
                      {u.name}
                    </LinkButton>
                    {isPending && (
                      <Badge tone="warning" className="ml-2">
                        {tr('adminUsers.pendingBadge', 'Pending')}
                      </Badge>
                    )}
                    {u.dormant_locked_at ? (
                      <Badge
                        tone="critical"
                        className="ml-2"
                        data-testid="user-dormant-badge"
                        title={tr('adminUsers.lastLogin', 'Last login {{when}}', { when: u.last_login_at ? formatTime(u.last_login_at) : tr('adminUsers.neverLoggedIn', 'never signed in') })}
                      >
                        {tr('adminUsers.dormantBadge', 'Dormant lock')}
                      </Badge>
                    ) : isLocked(u) ? (
                      <Badge tone="warning" className="ml-2" data-testid="user-locked-badge">
                        {tr('adminUsers.lockedBadge', 'Locked')}
                      </Badge>
                    ) : null}
                    {(() => {
                      const temp = tempPasswordBadge(tr, u)
                      return temp && (
                        <Badge tone={temp.expired ? 'critical' : 'warning'} className="ml-2" data-testid="user-temp-password-badge" title={temp.title}>
                          {temp.text}
                        </Badge>
                      )
                    })()}
                    {u.builtin_admin_off && (
                      <Badge tone="warning" className="ml-2" data-testid="user-admin-off-badge" title={tr('adminUsers.offBadgeTitle', 'The built-in admin account is turned off (admin.enabled: false)')}>
                        {tr('adminUsers.offBadge', 'Off')}
                      </Badge>
                    )}
                  </td>
                  <td className="px-4 py-3">{u.email ?? '-'}</td>
                  <td className="px-4 py-3 text-fg-neutral-muted">{u.team || '-'}</td>
                  <td className="px-4 py-3">
                    <ActionButton
                      size="xsmall"
                      ref={isOpen ? roleAnchorRef : undefined}
                      data-testid={`user-role-${u.email ?? u.id}`}
                      loading={isUpdating}
                      disabled={isUpdating || isBlocked}
                      onClick={(e) => {
                        roleAnchorRef.current = e.currentTarget
                        setOpenRoleDropdownUserId((prev) => (prev === u.id ? null : u.id))
                      }}
                      className="w-32 inline-flex items-center justify-between gap-2"
                      aria-haspopup="menu"
                      aria-expanded={isOpen}
                      suffixIcon={<ChevronDown className={`w-4 h-4 transition-transform motion-reduce:transition-none ${isOpen ? 'rotate-180' : ''}`} />}
                    >
                      <span className="truncate">{currentRoleName}</span>
                    </ActionButton>

                    {isOpen && (
                      <Menu aria-label={tr('adminUsers.table.role', 'Role')} anchorRef={roleAnchorRef} align="end" className="w-32 min-w-0" onClose={closeRoleDropdown}>
                        {/* Inline row dropdown sets the GLOBAL role → account
                            level only (Admin/Member/Pending). Read/Write are
                            granted per-cluster, not here. */}
                        {roles
                          .filter((r) => ['Admin', 'Member', 'Pending'].includes(r.name))
                          .map((role) => (
                            <MenuItem
                              key={role.id}
                              testId={`user-role-option-${role.name}`}
                              checked={currentRoleId === role.id}
                              onSelect={() => {
                                if (role.id === currentRoleId) return
                                setRoleDrafts((prev) => ({ ...prev, [u.id]: role.id }))
                                updateRoleMutation.mutate({ userId: u.id, roleId: role.id })
                              }}
                            >
                              {role.name}
                            </MenuItem>
                          ))}
                      </Menu>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    {passwordResetOffered(u) ? (
                    <ActionButton
                      size="xsmall"
                      loading={isResetting}
                      disabled={isResetting || isBlocked}
                      onClick={async () => {
                        const targetLabel = u.email ?? u.name
                        const ok = await confirm({
                          title: tr('adminUsers.resetPasswordTitle', 'Issue temporary password'),
                          message: tr('adminUsers.resetPasswordConfirm', 'Generate a new temporary password?\n\nTarget: {{target}}\n\n* The password will be shown only once: copy and share it with the user.', { target: targetLabel }),
                          confirmLabel: tr('adminUsers.reset', 'Reset password'),
                        })
                        if (!ok) return
                        resetPasswordMutation.mutate({ userId: u.id, targetLabel })
                      }}
                      className="inline-flex items-center gap-1.5 whitespace-nowrap"
                      title={tr('adminUsers.resetPasswordTitle', 'Issue temporary password')}
                      data-testid="user-reset-password"
                      prefixIcon={<RotateCcw className="w-3.5 h-3.5" />}
                    >
                      <span>{tr('adminUsers.reset', 'Reset password')}</span>
                    </ActionButton>
                    ) : (
                      <span
                        className="text-xs text-fg-neutral-subtle"
                        title={tr('adminUsers.resetPasswordSso', 'This account signs in with single sign-on and has no password to reset.')}
                        data-testid="user-reset-password-sso"
                      >
                        {tr('adminUsers.ssoAccount', 'SSO account')}
                      </span>
                    )}
                    {isLocked(u) && (
                      <ActionButton
                        size="xsmall"
                        loading={unlockMutation.isPending && unlockMutation.variables?.userId === u.id}
                        disabled={isBlocked || (unlockMutation.isPending && unlockMutation.variables?.userId === u.id)}
                        onClick={async () => {
                          const ok = await confirm({
                            title: tr('adminUsers.unlockDialogTitle', 'Unlock account'),
                            message: tr('adminUsers.unlockConfirm', 'Unlock this account?\n\nTarget: {{target}}', { target: u.email ?? u.name }),
                            confirmLabel: tr('adminUsers.unlock', 'Unlock'),
                          })
                          if (!ok) return
                          unlockMutation.mutate({ userId: u.id })
                        }}
                        data-testid="user-unlock"
                        className="ml-2 inline-flex items-center gap-1.5"
                        title={tr('adminUsers.unlockTitle', 'Clear the dormant lock and the password lock')}
                        prefixIcon={<Unlock className="w-3.5 h-3.5" />}
                      >
                        <span>{tr('adminUsers.unlock', 'Unlock')}</span>
                      </ActionButton>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    {isSelf ? (
                      <span className="text-xs text-fg-neutral-muted" title={tr('adminUsers.deleteSelfBlocked', 'You cannot delete your own account.')} data-testid="admin-users-self">
                        {tr('adminUsers.selfAccount', 'Your account')}
                      </span>
                    ) : (
                    <ActionButton
                      variant="criticalWeak"
                      size="xsmall"
                      data-testid={`user-delete-${u.email ?? u.id}`}
                      loading={isDeleting}
                      disabled={isDeleting || isBlocked}
                      onClick={async () => {
                        const ok = await confirm({
                          title: tr('adminUsers.deleteTitle', 'Delete user'),
                          message: tr('adminUsers.deleteConfirm', 'Delete this user?\n\nTarget: {{target}}\n\n* Deletions cannot be easily undone.', { target: u.email ?? u.name }),
                          confirmLabel: tr('adminUsers.delete', 'Delete'),
                          danger: true,
                        })
                        if (!ok) return
                        deleteUserMutation.mutate({ userId: u.id })
                      }}
                      title={tr('adminUsers.deleteTitle', 'Delete user')}
                      prefixIcon={<Trash2 className="w-3.5 h-3.5" />}
                    >
                      <span>{tr('adminUsers.delete', 'Delete')}</span>
                    </ActionButton>
                    )}
                  </td>
                </tr>
              )
            })}
            {filteredRows.length === 0 && <TableEmptyRow colSpan={USER_COLUMNS} resource="admin-users" searching={!!query} />}
          </TableBody>
          <TableFillerRows count={rowsPerPage - pagedRows.length} columnCount={USER_COLUMNS} />
        </Table>
        </div>
        <ListPager
          columnsId="admin/users"
          currentPage={currentPage}
          totalPages={pageCount}
          total={filteredRows.length}
          rowsPerPage={rowsPerPage}
          onPageChange={setPage}
          testId="admin-users-pager"
        />
      </Card>

      {/* User detail modal */}
      <UserDetailModal
        detailUserId={detailUserId}
        rows={rows}
        roles={roles}
        rolesError={rolesError}
        rolesReading={rolesReading}
        onReadRolesAgain={() => void readRolesAgain()}
        detailEditing={detailEditing}
        detailDraft={detailDraft}
        setDetailDraft={setDetailDraft}
        setDetailEditing={setDetailEditing}
        detailError={detailError}
        setDetailError={setDetailError}
        teamOptions={teamOptions}
        canEditUsers={canEditUsers}
        closeDetail={closeDetail}
        updateUserMutation={updateUserMutation}
        tr={tr}
      />

      {/* Pending approval modal */}
      {pendingModalOpen && (
        <Dialog
          onClose={() => setPendingModalOpen(false)}
          testId="admin-users-pending-window"
          body="scroll"
          icon={<Clock className="h-5 w-5 shrink-0 text-fg-warning" />}
          size="mdl"
          title={tr('adminUsers.pendingModal.title', 'Pending approval')}
          subtitle={tr('adminUsers.pendingModal.subtitle', 'Select users to approve and assign a role.')}
          footerStart={pendingRows.length > 0 && pendingSelectedIds.size > 0 ? (
            <span className="text-xs" data-testid="admin-users-pending-chosen">
              {tr('adminUsers.bulk.selectedEveryPage', '{{count}} selected, on every page', { count: pendingSelectedIds.size })}
            </span>
          ) : undefined}
          footer={pendingRows.length > 0 ? (
            /* Approving a pending user sets the GLOBAL account level.
               Member = approved (access via per-cluster grants); Admin =
               global superuser. Cluster Read/Write is granted separately. */
            <>
              <ActionButton
                variant="brandSolid"
                size="small"
                onClick={() => handlePendingBulkApprove('Member')}
                disabled={pendingSelectedIds.size === 0 || bulkUpdateRoleMutation.isPending}
              >
                {tr('adminUsers.bulk.approveMember', 'Approve as Member')}
              </ActionButton>
              <ActionButton
                size="small"
                onClick={() => handlePendingBulkApprove('Admin')}
                disabled={pendingSelectedIds.size === 0 || bulkUpdateRoleMutation.isPending}
              >
                {tr('adminUsers.bulk.approveAdmin', 'Approve as Admin')}
              </ActionButton>
            </>
          ) : null}
        >
          {pendingRows.length === 0 ? (
            <ResultSection size="small" title={tr('adminUsers.pendingModal.empty', 'No pending users.')} />
          ) : (
            <>
              <SearchInput
                data-initial-focus
                value={pendingSearch}
                onValueChange={setPendingSearch}
                placeholder={tr('adminUsers.searchPlaceholder', 'Search by name, email or team…')}
                aria-label={tr('adminUsers.searchPlaceholder', 'Search by name, email or team…')}
                data-testid="admin-users-pending-search"
              />
              <EditorFrame className="mt-3 overflow-x-auto">
                <Table size="dense" className="!text-sm leading-4 [&_tr>*]:py-2.5">
                  <TableHead>
                    <tr>
                      <Th width={40}>
                        <Checkbox
                          checked={allPendingSelected(pendingSelectedIds, pendingSearching ? pendingFoundIds : pendingIds)}
                          onCheckedChange={toggleAllPending}
                          title={selectAllLabel}
                          aria-label={selectAllLabel}
                          data-testid="admin-users-pending-select-all"
                        />
                      </Th>
                      <Th>{tr('adminUsers.table.name', 'Name')}</Th>
                      <Th>{tr('adminUsers.table.email', 'Email')}</Th>
                      <Th>{tr('adminUsers.form.team', 'Team')}</Th>
                    </tr>
                  </TableHead>
                  <TableBody divided={false}>
                    {pendingPageRows.map((u) => {
                      const isChecked = pendingSelectedIds.has(u.id)
                      return (
                        <tr
                          key={u.id}
                          className="border-t border-stroke-neutral-subtle text-fg-neutral cursor-pointer hover:bg-bg-layer-default/50"
                          onClick={() => togglePendingSelect(u.id)}
                          data-testid="admin-users-pending-row"
                        >
                          <Td>
                            <Checkbox
                              checked={isChecked}
                              onCheckedChange={() => togglePendingSelect(u.id)}
                              onClick={(e) => e.stopPropagation()}
                              aria-label={tr('adminUsers.bulk.selectAccount', 'Select {{account}}', { account: pendingAccountName(u) })}
                            />
                          </Td>
                          <Td>{u.name}</Td>
                          <Td className="text-fg-neutral-muted">{u.email ?? '-'}</Td>
                          <Td className="text-fg-neutral-subtle">{u.team ?? '-'}</Td>
                        </tr>
                      )
                    })}
                    {pendingFound.length === 0 && (
                      <tr data-testid="admin-users-pending-no-results">
                        <td colSpan={4} className="px-3 py-6 text-center text-fg-neutral-muted">{tr('common.noSearchResults', 'No results found.')}</td>
                      </tr>
                    )}
                  </TableBody>
                </Table>
              </EditorFrame>
              <div data-testid="admin-users-pending-pages">{pendingNav}</div>

              {actionError && (
                <Callout tone="critical" className="mt-4" role="alert" data-testid="admin-users-bulk-error">
                  {actionError}
                </Callout>
              )}
            </>
          )}
        </Dialog>
      )}

      {/* Bulk upload modal */}
      {bulkUploadModalOpen && (
        <Dialog
          size="smd"
          onClose={() => { setBulkUploadModalOpen(false); setBulkUploadResult(null) }}
          body="scroll"
          title={tr('adminUsers.bulkUploadTitle', 'Bulk upload users')}
          subtitle={tr('adminUsers.bulkUploadDesc', 'Download the CSV template, fill in user data, and upload it.')}
          footer={
            <ActionButton size="small" className="hit-area-40" onClick={() => { setBulkUploadModalOpen(false); setBulkUploadResult(null) }}>
              {tr('adminUsers.form.cancel', 'Cancel')}
            </ActionButton>
          }
        >
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-3 border-b border-stroke-neutral-muted py-3">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-bg-neutral-weak text-xs font-medium text-fg-neutral-muted">1</span>
              <span className="flex-1 text-sm text-fg-neutral">{tr('adminUsers.bulkStep1', 'Download CSV template')}</span>
              <ActionButton size="small" data-initial-focus onClick={downloadCsvTemplate} prefixIcon={<Download className="w-3.5 h-3.5" />}>
                {tr('adminUsers.bulkDownload', 'Download')}
              </ActionButton>
            </div>

            <div className="flex flex-wrap items-center gap-3 border-b border-stroke-neutral-muted py-3">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-bg-neutral-weak text-xs font-medium text-fg-neutral-muted">2</span>
              <span className="flex-1 text-sm text-fg-neutral">{tr('adminUsers.bulkStep2', 'Upload filled CSV file')}</span>
              <FilePicker
                kind="csv"
                variant="button"
                primary
                loading={bulkCreateMutation.isPending}
                onFile={handleFileUpload}
                label={tr('adminUsers.bulkUploadBtn', 'Upload')}
              />
            </div>

            <Checkbox
              checked={bulkMustChange}
              onCheckedChange={setBulkMustChange}
              label={tr('adminUsers.form.mustChange', 'Ask for a new password at the first sign-in')}
              data-testid="bulk-must-change"
            />

            <Box>
              <p className="text-xs text-fg-neutral-subtle mb-1">{tr('adminUsers.bulkFormat', 'CSV format:')}</p>
              <code className="text-xs text-fg-neutral-muted break-all" data-testid="admin-users-bulk-format">{BULK_CSV_HEADER}</code>
            </Box>

            {bulkUploadResult && (
              <div className="space-y-2">
                {bulkUploadResult.created.length > 0 && (
                  <Callout tone="positive">
                    {tr('adminUsers.bulkCreated', 'Created {{count}} users.', { count: bulkUploadResult.created.length })}
                  </Callout>
                )}
                {bulkUploadResult.failed.length > 0 && (
                  <Callout tone="critical" role="alert" data-testid="admin-users-bulk-create-failed">
                    <div className="space-y-1">
                      <div className="font-medium">{bulkCreateSummary(t, bulkUploadResult.total, bulkUploadResult.failed.length)}</div>
                      {bulkFailureRows.map((row, i) => (
                        <div key={i} data-testid="admin-users-bulk-create-failed-row">{row}</div>
                      ))}
                      <div data-testid="admin-users-bulk-create-failed-pages">{bulkFailureNav}</div>
                    </div>
                  </Callout>
                )}
                {bulkUploadResult.error && (
                  <Callout tone="critical" role="alert" data-testid="admin-users-bulk-create-error">
                    {bulkUploadResult.error}
                  </Callout>
                )}
              </div>
            )}
          </div>
        </Dialog>
      )}

      <CreateUserModal
        open={createModalOpen}
        newUser={newUser}
        onChangeNewUser={setNewUser}
        teamOptions={teamOptions}
        roles={roles}
        mutation={createUserMutation}
        confirming={reconfirm.asking}
        onClose={() => {
          setCreateModalOpen(false)
          setNewUser({ name: '', email: '', password: '', role_id: 0, team: '', must_change_password: MUST_CHANGE_BY_DEFAULT })
          // an empty form opened later is not refused yet
          createUserMutation.reset()
        }}
        tr={tr}
      />

      {/* Reset password result modal — 1회용 평문 비밀번호 표시 */}
      {resetResult && (
        <Dialog
          onClose={closeResetResult}
          size="sm"
          testId="reset-password-result"
          body="scroll"
          icon={<KeyRound className="h-5 w-5 shrink-0 text-fg-neutral-muted" />}
          title={tr('adminUsers.resetResult.title', 'Password reset')}
          subtitle={tr('adminUsers.resetResult.target', 'Target: {{target}}', { target: resetResult.targetLabel })}
          footer={
            <ActionButton variant="brandSolid" size="small" onClick={closeResetResult} data-testid="reset-password-done">
              {resetResult.self
                ? tr('adminUsers.resetResult.signIn', 'Sign in again')
                : tr('adminUsers.resetResult.close', 'Close')}
            </ActionButton>
          }
        >
          <p className="text-xs text-fg-neutral-muted mb-2">
            {tr(
              'adminUsers.resetResult.warning',
              'Copy this temporary password now. It will not be shown again.',
            )}
          </p>
          <p className="text-xs text-fg-neutral-muted mb-2" data-testid="reset-password-until">
            {resetResultNotice(tr, resetResult.expiresAt)}
          </p>
          {adminsLeftNotice(tr, resetResult.adminsLeft, resetResult.latestSSO) && (
            <p className="text-xs text-fg-neutral-muted mb-2" data-testid="reset-password-admins-left">
              {adminsLeftNotice(tr, resetResult.adminsLeft, resetResult.latestSSO)}
            </p>
          )}
          {resetResult.self && (
            <p className="text-xs text-fg-warning-contrast mb-2" data-testid="reset-password-self">
              {tr('adminUsers.resetResult.self', 'This is your own account: closing this window signs you out. Sign in again with this password.')}
            </p>
          )}

          <Box padding="sm" className="flex items-center gap-2">
            <code className="flex-1 font-mono text-sm text-fg-warning-contrast break-all" data-testid="reset-password-value">
              {resetResult.password}
            </code>
            <ActionButton
              size="xsmall"
              data-initial-focus
              onClick={async () => {
                const ok = await copyText(resetResult.password)
                setResetCopyFailed(!ok)
                if (!ok) return
                // Copied stays on the button while the window shows this password
                setResetCopied(true)
              }}
              className="inline-flex items-center gap-1"
              prefixIcon={<Copy className="h-3.5 w-3.5" />}
            >
              {resetCopied
                ? tr('adminUsers.resetResult.copied', 'Copied')
                : tr('adminUsers.resetResult.copy', 'Copy')}
            </ActionButton>
          </Box>
          {resetCopyFailed && (
            <p role="alert" data-testid="reset-password-copy-failed" className="mt-2 text-xs text-fg-critical">
              {tr('common.copyFailed', 'Not copied: the browser did not take it. Select the text and copy it yourself.')}
            </p>
          )}
        </Dialog>
      )}

      <ReauthModal open={reauthModalOpen} tr={tr} />
      {reconfirm.dialog}
    </PageShell>
  )
}
