import { failureText } from '@/utils/failureText'
import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { KeyRound } from '@/components/ui/icons'

import { api } from '@/services/api'
import { clustersApi } from '@/services/api/clusters'
import type { AccessRequest } from '@/services/api/access_requests'
import type { Member } from '@/services/api/types'
import { ActionFailure } from '@/components/ActionFailure'
import { ActionButton } from '@/components/ui/ActionButton'
import { Callout } from '@/components/ui/Callout'
import { Card } from '@/components/ui/Card'
import { Dialog } from '@/components/ui/Dialog'
import { Field } from '@/components/ui/Field'
import { ResultSection } from '@/components/ui/ResultSection'
import { SectionHead } from '@/components/ui/SectionHead'
import Select from '@/components/ui/Select'
import { Textarea, TextField } from '@/components/ui/TextField'
import StatusBadge from '@/components/AccessRequestStatusBadge'
import AccessHelp from '@/components/AccessHelp'
import { usePagination } from '@/components/resource-detail/usePagination'
import { pagerNav } from '@/components/resource-detail/useServerPods'
import { formatDuration, formatWhen } from '@/pages/admin/accessRequestFormat'
import { parseNamespaceList } from '@/utils/namespaceScope'
import { addonList, addonNames } from '@/utils/clusterAddons'
import { keepSameRead } from '@/utils/keepSameRead'
import { SnackbarNotice } from '@/components/ui/SnackbarNotice'
import { MY_REQUESTS_PER_PAGE, myRequestsKey, myRequestsQuery } from './myRequestPages'
import { Divider } from '@/components/ui/Divider'
import { ReadFailed } from '@/components/ReadFailed'
import { LoadingSection } from '@/components/ui/LoadingSection'

// Settings → Cluster access: the signed-in user's role on each cluster, a
// "request temporary access" modal (role, duration, reason) and their
// requests. Shown only while the installation has access requests on. An
// approval signs the user out (their token is revoked); the next sign-in
// carries the role until it expires. Both lists page ten at a time as a
// drawer's tables do: the clusters in the browser, the requests on the server,
// which counts them all.

const DURATIONS = [30, 60, 120, 240, 480]

export default function ClusterAccessSection({ me }: { me: Member | undefined }) {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, opts?: Record<string, unknown>) => t(key, { defaultValue: fallback, ...opts })
  const queryClient = useQueryClient()

  const { data: config, error: configError, refetch: readConfigAgain } = useQuery({ queryKey: ['access-requests', 'config'], queryFn: api.getAccessRequestsConfig, staleTime: 60_000 })
  const enabled = !!config?.enabled
  const { data: clusters = [], error: clustersError, isLoading: clustersLoading, refetch: readClustersAgain } = useQuery({
    queryKey: ['clusters-accessible'],
    queryFn: () => clustersApi.listClusters(true),
    staleTime: 30_000,
    enabled,
  })
  // the newest requests say which cluster has one pending or approved now
  const { data: mine = [], error: mineError, refetch: readMineAgain } = useQuery({
    queryKey: ['access-requests', 'mine'],
    queryFn: api.listMyAccessRequests,
    refetchInterval: 30_000,
    enabled,
  })
  // My requests: one page of every request, the page being read keeps the rows shown before it
  const [requestPage, setRequestPage] = useState(1)
  const requestQuery = myRequestsQuery(requestPage)
  const requestsKey = myRequestsKey(requestQuery)
  const { data: requests, error: requestsError, refetch: readRequestsAgain, isPlaceholderData: requestsTurning } = useQuery({
    queryKey: requestsKey,
    queryFn: () => api.listMyAccessRequestsPage(requestQuery),
    placeholderData: keepSameRead(requestsKey, ['limit', 'offset']),
    refetchInterval: 30_000,
    enabled,
  })
  const requestRows = requests?.items ?? []
  const requestTotal = requests?.total ?? 0
  const requestPages = Math.max(1, Math.ceil(requestTotal / MY_REQUESTS_PER_PAGE))
  // a cancel that empties the last page shows the page before it
  useEffect(() => {
    if (requests && !requestsTurning && requestPage > requestPages) setRequestPage(requestPages)
  }, [requests, requestsTurning, requestPage, requestPages])
  // the pager does not turn while the next page loads
  const turnRequestPage = (next: (page: number) => number) => {
    if (!requestsTurning) setRequestPage(next)
  }

  // only "*" reaches every cluster; admin.* keys open admin pages and still need a grant per cluster
  const isGlobalAdmin = (me?.permissions_matrix?.['*'] ?? []).includes('*')
  const myRoles = me?.cluster_roles ?? {}
  const durations = useMemo(() => {
    const max = (config?.max_hours ?? 8) * 60
    const list = DURATIONS.filter((m) => m <= max)
    if (!list.includes(max)) list.push(max)
    return list
  }, [config])

  const [target, setTarget] = useState<string | null>(null)
  const [role, setRole] = useState('')
  const [duration, setDuration] = useState(60)
  const [reason, setReason] = useState('')
  const [namespaces, setNamespaces] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  // one line per cluster the user reaches, ten a page
  const clusterRoles = me?.cluster_roles
  const rows = useMemo(() => clusters.map((c) => ({ cluster: c, role: clusterRoles?.[c.id] ?? '' })), [clusters, clusterRoles])
  const { items: shownRows, nav: rowsNav } = usePagination(rows, 10)
  // A namespace-scoped grant may only ask within its namespaces; the field is prefilled and required then.
  const myNamespaces = me?.cluster_namespaces ?? {}
  const scopedTo = target ? myNamespaces[target] : undefined
  const namespaceList = parseNamespaceList(namespaces)

  const open = (clusterId: string) => {
    const current = myRoles[clusterId]
    const choices = (config?.roles ?? []).filter((r) => r !== current)
    setRole(choices[0] ?? config?.roles?.[0] ?? '')
    setDuration(durations.includes(60) ? 60 : durations[0])
    setReason('')
    setNamespaces((myNamespaces[clusterId] ?? []).join(', '))
    setError(null)
    // "Request sent" was the last request's; it goes with the next action
    setNotice(null)
    setTarget(clusterId)
  }

  const create = useMutation({
    mutationFn: () =>
      api.createAccessRequest({
        cluster_id: target!,
        role,
        duration_minutes: duration,
        reason: reason.trim(),
        ...(namespaceList.length > 0 ? { namespaces: namespaceList } : {}),
      }),
    onSuccess: () => {
      setTarget(null)
      setNotice(tr('accessRequests.mine.sent', 'Request sent. An admin will review it; once approved you will be signed out and back in with the role.'))
      queryClient.invalidateQueries({ queryKey: ['access-requests', 'mine'] })
    },
    onError: (err: any) => setError(failureText(err)),
  })
  const cancel = useMutation({
    mutationFn: (id: string) => api.cancelAccessRequest(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['access-requests', 'mine'] }),
  })

  // whether access requests are on was not read: said, with no guess that they are off
  if (!config && configError) {
    return (
      <Card data-testid="account-cluster-access">
        <SectionHead title={tr('accessRequests.mine.title', 'Cluster access')} />
        <ReadFailed error={configError} onRetry={() => void readConfigAgain()} data-testid="cluster-access-config-failed"
          title={tr('accessRequests.mine.configReadFailed', 'Could not read the Cluster access settings: {{reason}}', { reason: failureText(configError) })} />
      </Card>
    )
  }
  if (!enabled) return null

  const pendingFor = (clusterId: string) => mine.find((r) => r.cluster_id === clusterId && r.status === 'pending')
  const activeFor = (clusterId: string) => mine.find((r) => r.cluster_id === clusterId && r.status === 'approved')

  return (
    <Card data-testid="account-cluster-access">
      <div className="flex items-center gap-3 mb-4">
        <Callout className="p-2">
          <KeyRound className="w-5 h-5 text-fg-neutral-muted" />
        </Callout>
        <SectionHead
          title={tr('accessRequests.mine.title', 'Cluster access')}
          description={tr('accessRequests.mine.subtitle', 'Your role on each cluster. Ask for a higher role for a limited time when you need it; an admin approves.')}
        />
      </div>

      {notice && <SnackbarNotice message={notice} tone="positive" testId="access-request-notice" onShown={() => setNotice(null)} />}

      {isGlobalAdmin ? (
        <div>
          <Divider className="mb-3" />
          <p className="text-sm text-fg-neutral">
            {tr('accessRequests.mine.globalAdmin', 'Global admin: you reach every cluster already; nothing to request.')}
          </p>
        </div>
      ) : rows.length === 0 && clustersError ? (
        <ReadFailed error={clustersError} onRetry={() => void readClustersAgain()} data-testid="cluster-access-failed" />
      ) : rows.length === 0 && clustersLoading ? (
        <LoadingSection size={24} testId="cluster-access-loading" />
      ) : rows.length === 0 ? (
        <ResultSection size="small" title={tr('accessRequests.mine.noClusters', 'You have no cluster access yet. Ask an admin for a grant first.')}>
          <AccessHelp className="text-sm" />
        </ResultSection>
      ) : (
        <div className="space-y-1.5" data-testid="cluster-access-rows">
          {shownRows.map(({ cluster, role: current }) => {
            const pending = pendingFor(cluster.id)
            const active = activeFor(cluster.id)
            const requestable = (config?.roles ?? []).some((r) => r !== current)
            return (
              <div key={cluster.id} className="flex flex-wrap items-center justify-between gap-3 border-b border-stroke-neutral-muted py-3" data-testid={`account-cluster-${cluster.id}`}>
                <div className="min-w-0">
                  <div className="text-sm text-fg-neutral break-all">{cluster.display_name}</div>
                  <div className="text-xs text-fg-neutral-muted">
                    {current || tr('accessRequests.mine.noRole', 'No role')}
                    {addonList(me?.cluster_addons?.[cluster.id]).length > 0 && (
                      <span data-testid={`account-cluster-addons-${cluster.id}`}>
                        {` · ${addonNames(me?.cluster_addons?.[cluster.id])}`}
                        {!!myNamespaces[cluster.id]?.length && ` (${tr('clusterAddon.noEffect', 'no effect: limited to namespaces')})`}
                      </span>
                    )}
                    {active?.expires_at && (
                      <span className="ml-2 text-fg-warning-contrast" data-testid={`account-cluster-until-${cluster.id}`}>
                        {tr('accessRequests.until', 'until {{time}}', { time: formatWhen(active.expires_at) })}
                      </span>
                    )}
                  </div>
                </div>
                {pending ? (
                  <span className="text-xs text-fg-warning-contrast" data-testid={`account-cluster-pending-${cluster.id}`}>
                    {tr('accessRequests.mine.pendingShort', 'Request pending')}
                  </span>
                ) : requestable ? (
                  <ActionButton
                    size="xsmall"
                    variant="brandSolid"
                    data-testid={`access-request-open-${cluster.id}`}
                    onClick={() => open(cluster.id)}
                  >
                    {tr('accessRequests.mine.request', 'Request temporary access')}
                  </ActionButton>
                ) : null}
              </div>
            )
          })}
          {/* only with more than one page: an empty last child would add the list's gap under the last row */}
          {rowsNav && <div data-testid="cluster-access-rows-pages">{rowsNav}</div>}
        </div>
      )}

      {/* without the requests a pending one would not show, and "My requests" would be gone */}
      {((!requests && requestsError) || (mine.length === 0 && mineError)) && (
        <div className="mt-5">
          <h3 className="text-subsection-title text-fg-neutral mb-2">{tr('accessRequests.mine.list', 'My requests')}</h3>
          <ReadFailed error={requestsError ?? mineError} onRetry={() => { void readRequestsAgain(); void readMineAgain() }} data-testid="my-access-requests-failed" />
        </div>
      )}

      {requestTotal > 0 && (
        <div className="mt-5">
          <h3 className="text-subsection-title text-fg-neutral mb-2">{tr('accessRequests.mine.list', 'My requests')}</h3>
          <div className="space-y-1.5" data-testid="my-access-requests">
            {requestRows.map((r: AccessRequest) => (
              <div key={r.id} className="flex flex-wrap items-center justify-between gap-3 border-b border-stroke-neutral-muted py-3 text-sm" data-testid={`my-access-request-${r.id}`}>
                <div className="min-w-0">
                  <div className="text-fg-neutral break-all">
                    <span className="font-medium">{r.cluster_name || r.cluster_id}</span> · {r.role} · {formatDuration(r.duration_minutes, t)}
                  </div>
                  <div className="text-xs text-fg-neutral-muted break-words">
                    {formatWhen(r.created_at)}
                    {r.expires_at && r.status === 'approved' && ` · ${tr('accessRequests.until', 'until {{time}}', { time: formatWhen(r.expires_at) })}`}
                    {r.decision_note && ` · ${r.decision_note}`}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <StatusBadge request={r} />
                  {r.status === 'pending' && (
                    <ActionButton
                      size="xsmall"
                      data-testid={`access-request-cancel-${r.id}`}
                      disabled={cancel.isPending}
                      onClick={() => { setNotice(null); cancel.mutate(r.id) }}
                    >
                      {tr('accessRequests.mine.cancel', 'Cancel')}
                    </ActionButton>
                  )}
                </div>
              </div>
            ))}
          </div>
          <ActionFailure error={cancel.error} action="cancel" testId="access-request-cancel-error" className="mt-2" />
          <div data-testid="my-access-requests-pages">{pagerNav(Math.min(requestPage, requestPages), MY_REQUESTS_PER_PAGE, requestTotal, turnRequestPage)}</div>
        </div>
      )}

      {target && (
        <Dialog
          size="md"
          title={tr('accessRequests.modal.title', 'Request temporary access')}
          subtitle={`${clusters.find((c) => c.id === target)?.display_name ?? target}${myRoles[target] ? ` · ${tr('accessRequests.modal.current', 'current role: {{role}}', { role: myRoles[target] })}` : ''}`}
          onClose={() => setTarget(null)}
          busy={create.isPending}
          testId="access-request-modal"
          footer={
            <>
              <ActionButton size="small" className="hit-area-40" onClick={() => setTarget(null)} disabled={create.isPending}>
                {tr('accessRequests.modal.cancel', 'Cancel')}
              </ActionButton>
              <ActionButton
                size="small"
                variant="brandSolid"
                data-testid="access-request-submit"
                loading={create.isPending}
                disabled={create.isPending || !role || !reason.trim() || (!!scopedTo?.length && namespaceList.length === 0)}
                onClick={() => create.mutate()}
              >
                {tr('accessRequests.modal.submit', 'Send request')}
              </ActionButton>
            </>
          }
        >
            <div className="space-y-3">
              <Field label={tr('accessRequests.modal.role', 'Role')} required>
                {(ids) => (
                  <Select
                    id={ids.id}
                    testId="access-request-role"
                    value={role}
                    onChange={setRole}
                    className="w-full"
                    options={(config?.roles ?? []).filter((r) => r !== myRoles[target]).map((r) => ({ value: r, label: r, testId: `access-request-role-opt-${r}` }))}
                  />
                )}
              </Field>
              <Field label={tr('accessRequests.modal.duration', 'Duration')}>
                {(ids) => (
                  <Select
                    id={ids.id}
                    testId="access-request-duration"
                    value={String(duration)}
                    onChange={(v) => setDuration(Number(v))}
                    className="w-full"
                    options={durations.map((m) => ({ value: String(m), label: formatDuration(m, t), testId: `access-request-duration-opt-${m}` }))}
                  />
                )}
              </Field>
              <Field
                label={tr('accessRequests.modal.namespaces', 'Namespaces')}
                required={!!scopedTo?.length}
                hint={
                  <span data-testid="access-request-namespaces-hint">
                    {scopedTo?.length
                      ? tr('accessRequests.modal.namespacesScoped', 'Your access here is limited to {{namespaces}}; a request stays within them.', { namespaces: scopedTo.join(', ') })
                      : tr('accessRequests.modal.namespacesHint', 'The temporary role applies to the listed namespaces only.')}
                  </span>
                }
              >
                {(ids) => (
                  <TextField
                    {...ids}
                    data-testid="access-request-namespaces"
                    value={namespaces}
                    onChange={(e) => setNamespaces(e.target.value)}
                    placeholder={tr('accessRequests.modal.namespacesPlaceholder', 'Empty = the whole cluster, or list some, comma-separated')}
                    className="w-full"
                  />
                )}
              </Field>
              <Field label={tr('accessRequests.modal.reason', 'Reason')} required>
                {(ids) => (
                  <Textarea
                    {...ids}
                    data-testid="access-request-reason"
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    rows={3}
                    maxLength={500}
                    placeholder={tr('accessRequests.modal.reasonPlaceholder', 'What you need to do and why (ticket, incident, deploy…)')}
                    className="w-full"
                  />
                )}
              </Field>
              {error && <div className="text-sm text-fg-critical-contrast" data-testid="access-request-error">{error}</div>}
            </div>
        </Dialog>
      )}
    </Card>
  )
}
