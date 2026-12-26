import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, Member, AdminOrganization } from '@/services/api'
import { Plus, Trash2, Users } from '@/components/ui/icons'
import { useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ActionFailure } from '@/components/ActionFailure'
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
import { Table, TableBody, TableFillerRows, TableHead, Th, Td } from '@/components/ui/Table'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import { Field } from '@/components/ui/Field'
import { TextField } from '@/components/ui/TextField'
import { ListPager } from '@/components/ui/TablePagination'
import { Callout } from '@/components/ui/Callout'
import { LoadingSection } from '@/components/ui/LoadingSection'
import { failureText } from '@/utils/failureText'
import { RefreshFailure } from '@/components/RefreshFailure'
import { announceCreated, announceDeleted } from '@/services/createdNoticeStore'
import { failureOf } from '@/hooks/useRefresh'
import { usePermission } from '@/hooks/usePermission'
import { useAdaptiveTable } from '@/hooks/useAdaptiveTable'
import { useConfirm } from '@/services/confirm'
import { pageOf } from '@/utils/listPages'
import { NAME_MAX } from '@/utils/nameLimits'
import { teamsMatching } from './admin/adminListSearch'
import { Avatar } from '@/components/ui/Avatar'
import { ReadFailed } from '@/components/ReadFailed'

// Admin → Teams: the teams users pick from, each with its member count. The page is as high as the screen and the
// list pages the teams, as many as fit (or the footer's fixed choice); the search reads every team's name.
const TEAM_COLUMNS = 2

const TEAM_MEMBERS_MAX = 500

export default function AdminOrganizations() {
  const queryClient = useQueryClient()
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, options?: Record<string, any>) =>
    t(key, { defaultValue: fallback, ...options })
  const confirm = useConfirm()

  const [newTeam, setNewTeam] = useState('')
  // Add pressed with no name: why, as the field was at the press, said under it until a name is typed; each press
  // draws the line anew, so a screen reader says it again
  const [nameProblem, setNameProblem] = useState<{ blank: boolean; press: number } | null>(null)
  const nameRef = useRef<HTMLInputElement>(null)
  const [selectedOrg, setSelectedOrg] = useState<AdminOrganization | null>(null)

  const { has: hasPerm } = usePermission()
  const canListUsers = hasPerm('admin.users.read')

  // With admin.users.read the list is the admin one: the teams made by hand and the SSO teams (a sign-in group each,
  // while team sync is on). Without it, the public list of teams made by hand.
  const { data: teams = [], error: teamsError, errorUpdatedAt: teamsErrorAt, refetch: readTeamsAgain } = useQuery<AdminOrganization[]>({
    queryKey: ['organizations', canListUsers ? 'all' : 'team'],
    queryFn: async () =>
      canListUsers
        ? api.adminListOrganizations()
        : (await api.listOrganizations('team')).map((o) => ({ ...o, members: 0 })),
  })

  const { data: allUsers = [], error: usersError, isLoading: usersLoading, refetch: readUsersAgain } = useQuery<Member[]>({
    queryKey: ['admin-users', 'all'],
    queryFn: api.adminListAllUsers,
    enabled: canListUsers,
    staleTime: 10000,
  })

  // with no users read, a team made by hand is counted by the server's number, and its people are not "none"
  const usersUnread = allUsers.length === 0 && !!usersError

  // an SSO team's people come from the server (they are in no user's team field)
  const ssoSelected = selectedOrg?.type === 'oidc_team'
  const { data: ssoMembers = [], error: ssoMembersError, isLoading: ssoMembersLoading } = useQuery({
    queryKey: ['organization-members', selectedOrg?.id],
    queryFn: () => api.adminTeamMembers(selectedOrg!.id),
    enabled: ssoSelected && canListUsers,
  })
  const orgMembers: { id: string; name: string; email?: string | null; role?: { name: string } | null }[] = selectedOrg
    ? ssoSelected
      ? ssoMembers
      : allUsers.filter((u) => u.team === selectedOrg.name)
    : []

  // the server lists up to 500 of a team (auth-service TeamMembersMax); the row's count is the whole team, and a list under
  // the cap that differs from it is a count that moved since the list was read, not a cut list
  const ssoTotal = ssoSelected && selectedOrg ? selectedOrg.members : 0
  const ssoTruncated = ssoSelected && !ssoMembersLoading && !ssoMembersError && ssoMembers.length >= TEAM_MEMBERS_MAX && ssoTotal > ssoMembers.length

  const [search, setSearch] = useState('')
  const found = useMemo(() => teamsMatching(teams, search), [teams, search])
  const [page, setPage] = useState(1)
  const { containerRef, bodyRef, theadRef, firstRowRef, rowsPerPage } = useAdaptiveTable({ recalculationKey: found.length })
  const shown = pageOf(found, page, rowsPerPage)

  const createMutation = useMutation({
    mutationFn: ({ type, name }: { type: 'team'; name: string }) => api.adminCreateOrganization(type, name),
    onSuccess: (_data, vars) => {
      queryClient.invalidateQueries({ queryKey: ['organizations'] })
      announceCreated(window.location.pathname, [{ kind: 'Team', name: vars.name }])
      setNewTeam('')
    },
  })

  const deleteMutation = useMutation({
    mutationFn: ({ id }: { id: number; type: string }) => api.adminDeleteOrganization(id),
    onSuccess: (_data, vars) => {
      queryClient.invalidateQueries({ queryKey: ['organizations'] })
      announceDeleted(window.location.pathname, { kind: 'Team', name: teams.find((o) => o.id === vars.id)?.name ?? String(vars.id) })
    },
  })

  const renderSection = (
    title: string,
    subtitle: string,
    items: AdminOrganization[],
    type: 'team',
    inputValue: string,
    setInputValue: (v: string) => void,
  ) => (
    <Card ref={containerRef} data-list-tall-head="" fill>
      <h2 className="text-section-title text-fg-neutral shrink-0">{title}</h2>
      <p className="mt-1 text-sm text-fg-neutral-muted shrink-0">{subtitle}</p>

      <form
        className="mt-4 shrink-0"
        onSubmit={(e) => {
          e.preventDefault()
          const name = inputValue.trim()
          if (!name) {
            setNameProblem((p) => ({ blank: inputValue !== '', press: (p?.press ?? 0) + 1 }))
            // an earlier Add's failure is not about this press, so only this reason shows; an Add on its way is left be
            if (createMutation.isError) createMutation.reset()
            nameRef.current?.focus()
            return
          }
          createMutation.mutate({ type, name })
        }}
      >
        <Field
          label={tr('adminOrg.nameLabel', 'Team name')}
          announce
          problemKey={nameProblem?.press}
          problemTestId="team-name-problem"
          problem={nameProblem ? (nameProblem.blank
            ? tr('adminOrg.nameBlank', 'Enter a team name: spaces alone are not one.')
            : tr('adminOrg.nameRequired', 'Enter a team name.')) : undefined}
        >
          {(ids) => (
          <div className="flex gap-2">
            <TextField
              {...ids}
              ref={nameRef}
              value={inputValue}
              maxLength={NAME_MAX}
              onChange={(e) => {
                setInputValue(e.target.value)
                if (e.target.value.trim()) setNameProblem(null)
                if (createMutation.isError) createMutation.reset()
              }}
              className="h-auto min-w-0 flex-1 self-stretch"
              placeholder={tr('adminOrg.inputPlaceholder', 'Enter name…')}
            />
            <ActionButton
              variant="brandSolid"
              type="submit"
              data-testid="team-add"
              loading={createMutation.isPending}
              disabled={createMutation.isPending}
              prefixIcon={<Plus className="w-4 h-4" />}
            >
              {tr('adminOrg.add', 'Add')}
            </ActionButton>
          </div>
          )}
        </Field>
      </form>

      <SearchInput size="small"
        className="mt-3 shrink-0"
        value={search}
        onValueChange={(v) => { setSearch(v); setPage(1) }}
        placeholder={tr('adminOrg.searchPlaceholder', 'Search teams by name…')}
        aria-label={tr('adminOrg.searchPlaceholder', 'Search teams by name…')}
        data-testid="teams-search"
      />

      {createMutation.isError && createMutation.variables?.type === type && (
        <Callout tone="critical" role="alert" data-testid="team-add-error" className="mt-2 shrink-0">
          {tr('adminOrg.addError', 'Not added: {{reason}}', { reason: failureText(createMutation.error) })}
        </Callout>
      )}
      {deleteMutation.isError && deleteMutation.variables?.type === type && (
        <ActionFailure error={deleteMutation.error} action="delete" testId="team-delete-error" className="mt-2 shrink-0" />
      )}
      <RefreshFailure failure={items.length ? failureOf(teamsError, teamsErrorAt) : null} className="mt-2" />

      <div ref={bodyRef} className="mt-4 overflow-x-auto flex-1 min-h-0">
        <Table size="dense" className="!text-sm leading-4 [&_tr>*]:py-[9px] [&_tr>*:first-child]:pl-3.5" data-testid="teams-table">
          <TableHead ref={theadRef}>
            <tr>
              <Th>{tr('adminOrg.col.name', 'Name')}</Th>
              <Th width={56} />
            </tr>
          </TableHead>
          <TableBody>
        {shown.rows.map((item, idx) => {
          const sso = item.type === 'oidc_team'
          const memberCount = canListUsers
            ? sso || usersUnread || usersLoading
              ? item.members
              : allUsers.filter((u) => u.team === item.name).length
            : null
          return (
            <tr
              key={item.id}
              data-testid={`team-row-${item.name}`}
              ref={idx === 0 ? firstRowRef : undefined}
              className="hover:bg-bg-layer-basement/60 transition-colors"
            >
              <Td>
              <LinkButton
                tone="neutral"
                size="sm"
                onClick={() => setSelectedOrg(item)}
                disabled={!canListUsers}
                className="text-fg-neutral flex items-center gap-2 text-left"
                title={canListUsers ? tr('adminOrg.viewMembers', 'View members') : ''}
              >
                <span>{item.name}</span>
                {sso && (
                  <Badge
                    tone="informative"
                    data-testid={`team-sso-${item.name}`}
                    title={tr('adminOrg.ssoTitle', 'Made from the sign-in group {{group}}', { group: item.external_id ?? '' })}
                  >
                    {tr('adminOrg.sso', 'SSO')}
                  </Badge>
                )}
                {memberCount !== null && (
                  <Badge icon={<Users />}>{memberCount}</Badge>
                )}
              </LinkButton>
              </Td>
              <Td className="text-right">
              <IconButton
                data-testid={`team-delete-${item.name}`}
                aria-label={tr('adminOrg.deleteTitle', 'Delete')}
                onClick={async () => {
                  const ok = await confirm({
                    title: tr('adminOrg.deleteDialogTitle', 'Delete team'),
                    message: sso
                      ? tr('adminOrg.deleteSsoConfirm', 'Delete the SSO team "{{name}}"? The dashboards shared with it lose that share. A member who signs in again gets a new team of the same name, and the old shares do not come back.', { name: item.name })
                      : tr('adminOrg.deleteConfirm', 'Delete team "{{name}}"?', { name: item.name }),
                    confirmLabel: tr('adminOrg.deleteTitle', 'Delete'),
                    danger: true,
                  })
                  if (!ok) return
                  deleteMutation.mutate({ id: item.id, type: item.type })
                }}
                disabled={deleteMutation.isPending && deleteMutation.variables?.id === item.id}
                title={tr('adminOrg.deleteTitle', 'Delete')}
                icon={<Trash2 className="w-3.5 h-3.5" />}
              />
              </Td>
            </tr>
          )
        })}
            {items.length === 0 && (
              <TableEmptyRow colSpan={TEAM_COLUMNS} resource="admin-teams" className="px-4 py-2 text-center text-sm text-fg-neutral-subtle" error={teamsError} onRetry={() => void readTeamsAgain()}>
                {tr('adminOrg.empty', 'No items registered.')}
              </TableEmptyRow>
            )}
            {items.length > 0 && found.length === 0 && (
              <TableEmptyRow colSpan={TEAM_COLUMNS} resource="admin-teams" searching className="px-4 py-2 text-center text-sm text-fg-neutral-subtle" />
            )}
          </TableBody>
          <TableFillerRows count={rowsPerPage - shown.rows.length} columnCount={TEAM_COLUMNS} cellClassName="py-2.5" />
        </Table>
      </div>
      <ListPager columnsId="admin/organizations" currentPage={shown.page} totalPages={shown.pages} total={found.length} rowsPerPage={rowsPerPage} onPageChange={setPage} testId="teams-pager" />
    </Card>
  )

  return (
    <PageShell className="h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))]">
      <PageHead
        className="shrink-0"
        title={tr('adminOrg.title', 'Teams')}
        description={tr('adminOrg.subtitle', 'Manage the list of Teams that users can select during registration.')}
      />

      {renderSection(
        tr('adminOrg.teamTitle', 'Team'),
        tr('adminOrg.teamSubtitle', 'Teams / Groups'),
        teams,
        'team',
        newTeam,
        setNewTeam,
      )}

      {selectedOrg && (
        <Dialog
          size="mdl"
          onClose={() => setSelectedOrg(null)}
          body="scroll"
          icon={<Users className="h-5 w-5 shrink-0 text-fg-neutral-muted" />}
          title={<span className="break-all">{selectedOrg.name}</span>}
          subtitle={
            <>
              {ssoSelected && selectedOrg.external_id && (
                <span className="block break-all">{tr('adminOrg.groupValue', 'Sign-in group: {{group}}', { group: selectedOrg.external_id })}</span>
              )}
              <span className="block">
                {tr('adminOrg.teamMembers', 'Team members')}
                {!(ssoSelected ? ssoMembersLoading || ssoMembersError : usersLoading || usersUnread) && <span className="ml-2">({orgMembers.length})</span>}
              </span>
            </>
          }
          footer={
            <ActionButton size="small" className="hit-area-40" onClick={() => setSelectedOrg(null)}>
              {tr('adminOrg.close', 'Close')}
            </ActionButton>
          }
        >
          {ssoSelected && ssoMembersError ? (
            <ResultSection size="small" tone="critical" title={tr('adminOrg.membersError', 'Could not read the members: {{reason}}', { reason: failureText(ssoMembersError) })} />
          ) : ssoSelected && ssoMembersLoading ? (
            <LoadingSection size={24} testId="org-members-loading" label={tr('adminOrg.membersLoading', 'Reading the members…')} />
          ) : !ssoSelected && usersUnread ? (
            <ReadFailed error={usersError} onRetry={() => void readUsersAgain()} data-testid="org-members-failed" />
          ) : !ssoSelected && usersLoading ? (
            <LoadingSection size={24} testId="org-members-loading" label={tr('adminOrg.membersLoading', 'Reading the members…')} />
          ) : orgMembers.length === 0 ? (
            <ResultSection size="small" title={tr('adminOrg.noMembers', 'No members in this organization.')} />
          ) : (
            <Table size="dense" className="!text-sm leading-4 [&_tr>*]:py-2.5 [&_tr>*:first-child]:pl-0 [&_tr>*:last-child]:pr-0">
              <TableHead sticky>
                <tr>
                  <Th>{tr('adminOrg.col.name', 'Name')}</Th>
                  <Th>{tr('adminOrg.col.email', 'Email')}</Th>
                  <Th>{tr('adminOrg.col.role', 'Role')}</Th>
                </tr>
              </TableHead>
              <TableBody divided={false}>
                {orgMembers.map((u) => (
                  <tr key={u.id} className="border-t border-stroke-neutral-muted text-fg-neutral">
                    <Td><span className="flex items-center gap-2"><Avatar letter={u.name} size={24} />{u.name}</span></Td>
                    <Td className="text-fg-neutral-muted">{u.email ?? '-'}</Td>
                    <Td>
                      <Badge>{u.role?.name ?? '-'}</Badge>
                    </Td>
                  </tr>
                ))}
              </TableBody>
            </Table>
          )}
          {ssoTruncated && (
            <p className="mt-2 text-xs text-fg-neutral-muted" data-testid="org-members-truncated">
              {tr('adminOrg.membersTruncated', 'Showing {{shown}} of {{total}} members.', { shown: ssoMembers.length, total: ssoTotal })}
            </p>
          )}
        </Dialog>
      )}
    </PageShell>
  )
}
