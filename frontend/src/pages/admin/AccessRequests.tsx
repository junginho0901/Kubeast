import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Check, Clock, ShieldCheck, X } from '@/components/ui/icons'

import { api } from '@/services/api'
import StatusBadge from '@/components/AccessRequestStatusBadge'
import { ActionButton } from '@/components/ui/ActionButton'
import { Callout } from '@/components/ui/Callout'
import { Card } from '@/components/ui/Card'
import { Chip, ChipGroup } from '@/components/ui/Chip'
import { NotificationBadge } from '@/components/ui/NotificationBadge'
import { PageHead } from '@/components/ui/PageHead'
import PageShell from '@/components/ui/PageShell'
import { ResultSection } from '@/components/ui/ResultSection'
import { SearchInput } from '@/components/ui/SearchInput'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import { Table, TableBody, TableFillerRows, TableHead, TableSkeletonRows, Th } from '@/components/ui/Table'
import { ListPager } from '@/components/ui/TablePagination'
import { TextField } from '@/components/ui/TextField'
import { formatDuration, formatWhen } from './accessRequestFormat'
import { accessRequestQuery, pageCount, type AccessRequestTab } from './accessRequestPages'
import { answerPageSize } from '@/utils/fitServerPage'
import { keepSameRead } from '@/utils/keepSameRead'
import { usePendingAccessRequestCount } from '@/hooks/usePendingAccessRequestCount'
import { useAdaptiveTable } from '@/hooks/useAdaptiveTable'
import { utcTitle } from '@/utils/time'
import { givesChartBoundRole } from '@/utils/adminAccess'
import { announceDone, clearDone } from '@/services/createdNoticeStore'
import { failureText } from '@/utils/failureText'
import { sameGroupRefusal } from '@/utils/roleGroup'
import { parsePermissions } from '@/utils/permissions'
import { everyUntilRefused } from '@/services/queryDefaults'

// Admin review of access requests (temporary per-cluster role grants):
// pending requests to approve or reject with an optional note, and the
// history. The server refuses a decision on the reviewer's own request; the
// row says so instead of offering the buttons. Both tabs search by requester, cluster, role, reason and
// decider, and page: the page is as high as the screen and a page of the table is the rows it fits (or the
// footer's fixed choice). The server searches, pages and counts each tab, so the history reaches its first
// request; a page being read keeps the rows shown before it.

export default function AccessRequests() {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, opts?: Record<string, unknown>) => t(key, { defaultValue: fallback, ...opts })
  const queryClient = useQueryClient()
  const [tab, setTab] = useState<AccessRequestTab>('pending')
  const [notes, setNotes] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | null>(null)
  // the server searches every request, not only the page shown; asked once typing pauses
  const [searchInput, setSearchInput] = useState('')
  const [search, setSearch] = useState('')
  useEffect(() => {
    const timer = setTimeout(() => setSearch(searchInput.trim()), 300)
    return () => clearTimeout(timer)
  }, [searchInput])
  // the page goes back to 1 with another tab or search, in the same render (no read of the old page number)
  const pageKey = `${tab}\u0000${search}`
  const [paged, setPaged] = useState({ key: pageKey, page: 1 })
  const page = paged.key === pageKey ? paged.page : 1
  const setPage = (p: number) => setPaged({ key: pageKey, page: p })

  const { data: me } = useQuery({ queryKey: ['me'], queryFn: api.me, staleTime: 30_000, retry: false })
  // a role the chart binds is approved only by a global admin or an Admin of its cluster (givesChartBoundRole)
  const { data: roles = [] } = useQuery({ queryKey: ['roles'], queryFn: api.listRoles, staleTime: 60_000 })
  const chartBound = new Set(roles.filter((role) => role.chart_bound).map((role) => role.name))
  const approvalHeld = (role: string, cluster: string) =>
    chartBound.has(role) && !givesChartBoundRole(parsePermissions(me?.permissions_matrix), me?.cluster_roles, me?.cluster_namespaces, cluster)
  // a role whose name differs from another role's only in letter case or spaces is not approved (auth-service role_same_group)
  const sharedGroup = new Map(roles.filter((role) => role.same_group_as).map((role) => [role.name, role.same_group_as ?? '']))
  const sameGroupText = (role: string, other: string) =>
    tr('adminRoles.sameGroupRefused', 'Role "{{role}}" is not given on a cluster: its name differs from role "{{other}}" only in letter case, spaces or punctuation. Rename it in Role Management first.', { role, other })
  const { data: config } = useQuery({ queryKey: ['access-requests', 'config'], queryFn: api.getAccessRequestsConfig, staleTime: 60_000 })
  const { data: pendingCount = 0 } = usePendingAccessRequestCount({ enabled: true, refetchInterval: 30_000 })
  // The table takes the screen's height left and the server is asked for the rows it fits: measured again once rows
  // show (a row's height), not on each page, so turning pages keeps one page size.
  const [hasRows, setHasRows] = useState(false)
  const { containerRef, bodyRef, theadRef, firstRowRef, rowsPerPage, fit } = useAdaptiveTable({ recalculationKey: `${tab}:${hasRows}` })
  // Both tabs are read (the one not shown at its first page), so switching shows rows at once; each keeps the
  // rows it showed while its next page or page size loads, and waits for its own answer with another search.
  const tabQuery = (k: AccessRequestTab) => accessRequestQuery(k, search, tab === k ? page : 1, rowsPerPage, fit)
  const pendingKey = ['access-requests', 'admin', 'list', 'pending', tabQuery('pending')]
  const pendingList = useQuery({
    queryKey: pendingKey,
    queryFn: async () => {
      const q = tabQuery('pending')
      return { ...(await api.adminAccessRequestsPage(q)), offset: q.offset, limit: q.limit }
    },
    placeholderData: keepSameRead(pendingKey, ['offset', 'limit']),
    refetchInterval: everyUntilRefused(30_000),
  })
  const historyKey = ['access-requests', 'admin', 'list', 'history', tabQuery('history')]
  const historyList = useQuery({
    queryKey: historyKey,
    queryFn: async () => {
      const q = tabQuery('history')
      return { ...(await api.adminAccessRequestsPage(q)), offset: q.offset, limit: q.limit }
    },
    placeholderData: keepSameRead(historyKey, ['offset', 'limit']),
  })
  const list = tab === 'pending' ? pendingList : historyList
  const total = list.data?.total ?? 0
  // the pager follows the answer on screen: its page size (a first-page block cut at the rows that fit), and its
  // page, which does not turn while the next loads
  const shownLimit = list.data ? answerPageSize(list.data, rowsPerPage) : rowsPerPage
  const pagedRows = (list.data?.items ?? []).slice(0, shownLimit)
  const totalPages = pageCount(total, shownLimit)
  const shownPage = list.data ? list.data.offset / shownLimit + 1 : page
  // in the render the rows come in, so the row height is measured before that frame is painted
  if (pagedRows.length > 0 !== hasRows) setHasRows(pagedRows.length > 0)
  const turnPage = (p: number) => {
    if (!list.isPlaceholderData) setPage(p)
  }
  useEffect(() => {
    if (!list.isPlaceholderData && page > totalPages) setPaged({ key: pageKey, page: totalPages })
  }, [list.isPlaceholderData, page, totalPages, pageKey])

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ['access-requests'] })
    queryClient.invalidateQueries({ queryKey: ['cluster-user-roles'] })
    queryClient.invalidateQueries({ queryKey: ['user-cluster-roles'] })
  }
  const who = (id: string) => {
    const r = list.data?.items.find((x) => x.id === id)
    return r ? `${r.user_name} (${r.user_email}) · ${r.cluster_name} · ${r.role}` : id
  }
  const approve = useMutation({
    onMutate: () => clearDone(),
    mutationFn: (id: string) => api.adminApproveAccessRequest(id, notes[id] ?? ''),
    onSuccess: (_, id) => { setError(null); invalidate(); announceDone(window.location.pathname, 'accessRequests.admin.approved', 'Approved {{who}}', { who: who(id) }) },
    onError: (err: any) => {
      const shared = sameGroupRefusal(err)
      setError(shared ? sameGroupText(shared.role, shared.other) : failureText(err))
    },
  })
  const reject = useMutation({
    onMutate: () => clearDone(),
    mutationFn: (id: string) => api.adminRejectAccessRequest(id, notes[id] ?? ''),
    onSuccess: (_, id) => { setError(null); invalidate(); announceDone(window.location.pathname, 'accessRequests.admin.rejected', 'Rejected {{who}}', { who: who(id) }) },
    onError: (err: any) => setError(failureText(err)),
  })
  const busy = approve.isPending || reject.isPending

  return (
    <PageShell className="h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))]">
      <div className="shrink-0">
        <PageHead
          title={<span className="flex items-center gap-2"><ShieldCheck className="w-6 h-6 text-fg-neutral-muted" />{tr('accessRequests.title', 'Access Requests')}</span>}
          description={tr(
            'accessRequests.admin.subtitle',
            'Users ask for a higher role on a cluster for a limited time. Approving grants it until the time runs out, then the previous role comes back. You cannot decide your own request.',
          )}
        />
        {config && !config.enabled && (
          <Callout tone="warning" className="mt-2" data-testid="access-requests-disabled">
            {tr('accessRequests.disabled', 'Access requests are off on this installation (auth.accessRequests.enabled).')}
          </Callout>
        )}
      </div>

      <ChipGroup aria-label={tr('accessRequests.title', 'Access Requests')} className="shrink-0">
        {(['pending', 'history'] as const).map((k) => (
          <Chip key={k} data-testid={`access-requests-tab-${k}`} onClick={() => setTab(k)} selected={tab === k}>
            {k === 'pending' ? tr('accessRequests.tabs.pending', 'Pending') : tr('accessRequests.tabs.history', 'History')}
            {k === 'pending' && pendingCount > 0 && (
              <NotificationBadge tone="pending" count={pendingCount} className="ml-2" />
            )}
          </Chip>
        ))}
      </ChipGroup>

      <SearchInput size="small"
        value={searchInput}
        onValueChange={setSearchInput}
        aria-label={tr('accessRequests.searchPlaceholder', 'Search by requester, cluster, role, reason or reviewer…')}
        placeholder={tr('accessRequests.searchPlaceholder', 'Search by requester, cluster, role, reason or reviewer…')}
        data-testid="access-requests-search"
        className="shrink-0"
      />

      {error && (
        <Callout tone="critical" className="shrink-0" data-testid="access-requests-error">
          {error}
        </Callout>
      )}

      <Card {...{ ref: containerRef }} fill>
        <div ref={bodyRef} className="overflow-x-auto flex-1 min-h-0">
        <Table>
          <TableHead ref={theadRef}>
            <tr>
              <Th>{tr('accessRequests.columns.requester', 'Requester')}</Th>
              <Th>{tr('accessRequests.columns.cluster', 'Cluster')}</Th>
              <Th>{tr('accessRequests.columns.role', 'Role')}</Th>
              <Th>{tr('accessRequests.columns.duration', 'Duration')}</Th>
              <Th>{tr('accessRequests.columns.reason', 'Reason')}</Th>
              <Th>{tr('accessRequests.columns.requested', 'Requested')}</Th>
              {tab === 'pending' ? (
                <Th align="right">{tr('accessRequests.columns.actions', 'Decision')}</Th>
              ) : (
                <>
                  <Th>{tr('accessRequests.columns.status', 'Status')}</Th>
                  <Th>{tr('accessRequests.columns.decidedBy', 'Decided by')}</Th>
                  <Th>{tr('accessRequests.columns.expires', 'Until')}</Th>
                </>
              )}
            </tr>
          </TableHead>
          <TableBody data-testid={`access-requests-table-${tab}`}>
            {list.isLoading ? (
              <TableSkeletonRows columns={tab === 'pending' ? 7 : 9} label={t('common.loading', { defaultValue: 'Loading…' })} />
            ) : list.isError && !list.data ? (
              <tr><td colSpan={9}><ResultSection size="small" tone="critical" data-testid="access-requests-load-error" title={(list.error as any)?.response?.data?.detail || (list.error as Error).message} /></td></tr>
            ) : pagedRows.length === 0 ? (
              <TableEmptyRow colSpan={9} resource="access-requests" searching={!!search} />
            ) : (
              pagedRows.map((r, idx) => {
                const own = me?.id === r.user_id
                return (
                  <tr key={r.id} ref={idx === 0 ? firstRowRef : undefined} data-testid={`access-request-row-${r.id}`} className="text-fg-neutral">
                    <td className="px-4 py-3">
                      <div>{r.user_name || r.user_email}</div>
                      <div className="text-xs text-fg-neutral-muted">{r.user_email}</div>
                    </td>
                    <td className="px-4 py-3">{r.cluster_name || r.cluster_id}</td>
                    <td className="px-4 py-3 font-medium">{r.role}</td>
                    <td className="px-4 py-3 whitespace-nowrap"><span className="inline-flex items-center gap-1"><Clock className="w-3.5 h-3.5 text-fg-neutral-muted" />{formatDuration(r.duration_minutes, t)}</span></td>
                    <td className="px-4 py-3 max-w-xs whitespace-pre-wrap wrap-break-word text-fg-neutral">{r.reason}</td>
                    <td className="px-4 py-3 text-fg-neutral-muted whitespace-nowrap" title={utcTitle(r.created_at)}>{formatWhen(r.created_at)}</td>
                    {tab === 'pending' ? (
                      <td className="px-4 py-3">
                        {own ? (
                          <div className="text-right text-xs text-fg-neutral-muted" data-testid={`access-request-own-${r.id}`}>
                            {tr('accessRequests.admin.own', 'Another admin must decide your own request.')}
                          </div>
                        ) : (
                          <div className="flex items-center justify-end gap-2 whitespace-nowrap">
                            <TextField
                              size="small"
                              data-testid={`access-request-note-${r.id}`}
                              value={notes[r.id] ?? ''}
                              onChange={(e) => setNotes((n) => ({ ...n, [r.id]: e.target.value }))}
                              placeholder={tr('accessRequests.admin.notePlaceholder', 'Note (optional)')}
                              className="w-40"
                            />
                            {sharedGroup.has(r.role) ? (
                              <span className="max-w-56 whitespace-normal text-right text-xs text-fg-warning-strong" data-testid={`access-request-same-group-${r.id}`}>
                                {sameGroupText(r.role, sharedGroup.get(r.role) ?? '')}
                              </span>
                            ) : approvalHeld(r.role, r.cluster_id) && (
                              <span className="max-w-56 whitespace-normal text-right text-xs text-fg-warning-strong" data-testid={`access-request-chart-bound-${r.id}`}>
                                {tr('accessRequests.admin.chartBound', 'The chart binds this role on the cluster: only a global admin or an Admin of this cluster can approve it.')}
                              </span>
                            )}
                            <ActionButton
                              size="xsmall"
                              data-testid={`access-request-approve-${r.id}`}
                              disabled={busy || approvalHeld(r.role, r.cluster_id) || sharedGroup.has(r.role)}
                              onClick={() => approve.mutate(r.id)}
                              className="shrink-0"
                            >
                              <Check className="w-3.5 h-3.5" />{tr('accessRequests.admin.approve', 'Approve')}
                            </ActionButton>
                            <ActionButton
                              size="xsmall"
                              variant="criticalWeak"
                              data-testid={`access-request-reject-${r.id}`}
                              disabled={busy}
                              onClick={() => reject.mutate(r.id)}
                              className="shrink-0"
                            >
                              <X className="w-3.5 h-3.5" />{tr('accessRequests.admin.reject', 'Reject')}
                            </ActionButton>
                          </div>
                        )}
                      </td>
                    ) : (
                      <>
                        <td className="px-4 py-3"><StatusBadge request={r} /></td>
                        <td className="px-4 py-3 text-fg-neutral-muted">
                          <div>{r.decided_by_email ?? '-'}</div>
                          {r.decision_note && <div className="text-xs text-fg-neutral-subtle">{r.decision_note}</div>}
                        </td>
                        <td className="px-4 py-3 text-fg-neutral-muted whitespace-nowrap" title={utcTitle(r.expires_at)}>{formatWhen(r.expires_at)}</td>
                      </>
                    )}
                  </tr>
                )
              })
            )}
          </TableBody>
          <TableFillerRows count={rowsPerPage - pagedRows.length} columnCount={tab === 'pending' ? 7 : 9} />
        </Table>
        </div>
        <ListPager columnsId="admin/access-requests" currentPage={shownPage} totalPages={totalPages} total={total} rowsPerPage={shownLimit} onPageChange={turnPage} testId="access-requests-pager" />
      </Card>
    </PageShell>
  )
}
