import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useLayoutEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { api, AuditLogEntry, AuditLogFilter, AuditVerifyReport, type AuditAnchor } from '@/services/api'
import { clustersApi } from '@/services/api/clusters'
import { usePermission } from '@/hooks/usePermission'
import { useAdaptiveTable } from '@/hooks/useAdaptiveTable'
import { ChevronDown, ChevronUp, Play, Search } from '@/components/ui/icons'
import { endOfMinuteISO, formatTime, parseTypedTime, utcTitle } from '@/utils/time'
import { auditExportCut, auditExportHref, auditLimitFilter, auditPageFilter } from './adminAuditPages'
import { answerPageSize } from '@/utils/fitServerPage'
import { ActionButton } from '@/components/ui/ActionButton'
import { Badge } from '@/components/ui/Badge'
import { Box } from '@/components/ui/Box'
import { Callout } from '@/components/ui/Callout'
import { Card } from '@/components/ui/Card'
import { DateTextInput } from '@/components/ui/DateTextInput'
import { Field } from '@/components/ui/Field'
import { IconButton } from '@/components/ui/IconButton'
import { PageHead } from '@/components/ui/PageHead'
import PageShell from '@/components/ui/PageShell'
import Select from '@/components/ui/Select'
import { Table, TableBody, TableFillerRows, TableHead, TableSkeletonRows, Th, Td } from '@/components/ui/Table'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import { TextField } from '@/components/ui/TextField'
import { ListPager } from '@/components/ui/TablePagination'
import RecordingPlayerModal from '@/components/RecordingPlayerModal'
import { RefreshFailure } from '@/components/RefreshFailure'
import { failureOf } from '@/hooks/useRefresh'
import { failureText } from '@/utils/failureText'
import { keepSameRead } from '@/utils/keepSameRead'
import { useFailedHold } from './alerts/useFailedHold'
import { useConfirm } from '@/services/confirm'
import { ActionFailure } from '@/components/ActionFailure'
import { useDownload } from '@/hooks/useDownload'
import { openOnPress } from '@/components/openOnPress'

const SERVICES = ['', 'auth', 'k8s', 'helm', 'ai', 'admin']
const RESULTS = ['', 'success', 'failure', 'unknown']
const COLUMNS = 8

export default function AdminAudit() {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, options?: Record<string, any>) =>
    t(key, { defaultValue: fallback, ...options })

  // The applied filter, the first row on screen (offset) and the first page's as_of; the rows per page are the table's
  // (auditLimitFilter).
  const [filter, setFilter] = useState<AuditLogFilter>({ offset: 0 })
  const [expandedId, setExpandedId] = useState<number | null>(null)
  const [playing, setPlaying] = useState<{ id: string; title: string } | null>(null)

  // Local draft for inputs; committed to `filter` on "Apply".
  const [draft, setDraft] = useState<AuditLogFilter>(filter)
  const [sinceText, setSinceText] = useState(() => (filter.since ? formatTime(filter.since).slice(0, 16) : ''))
  const [untilText, setUntilText] = useState(() => (filter.until ? formatTime(filter.until).slice(0, 16) : ''))

  // Rows per page from the screen's height (Fit) or the footer's choice. Each read writes an audit row, so the first
  // waits until the rows that fit are worked out (before the paint), and the row height is measured once rows came.
  const [rowsIn, setRowsIn] = useState(false)
  const { containerRef, bodyRef, theadRef, firstRowRef, rowsPerPage: fitted, fit } = useAdaptiveTable({ rowHeight: 38, recalculationKey: String(rowsIn) })
  const [measured, setMeasured] = useState(false)
  useLayoutEffect(() => setMeasured(true), [])
  const { perPage: rowsPerPage, settle } = useFailedHold(fitted)
  const request = auditLimitFilter(filter, rowsPerPage, fit)

  const queryClient = useQueryClient()
  // The answer carries the read it answers: the pager counts with its rows per page while another loads. The rows stay
  // while another page, page size or as_of of the same filter loads; another filter waits for its own answer.
  const listKey = ['admin-audit-logs', request]
  const { data, isLoading, isFetching, isPlaceholderData, refetch, error: listError, errorUpdatedAt } = useQuery({
    queryKey: listKey,
    queryFn: async () => ({ ...(await api.adminListAuditLogs(request)), request }),
    enabled: measured,
    placeholderData: keepSameRead(listKey, ['offset', 'limit', 'as_of']),
    // Audit log list is a read that itself produces an audit record
    // ("admin.audit.read"), so we want to poll sparingly. 60s is the minimum
    // automatic refetch interval; the user can hit "새로고침" for immediate
    // reads, and window-focus refetch is disabled for the same reason.
    staleTime: 60_000,
    refetchInterval: false,
    refetchOnWindowFocus: false,
    refetchOnMount: true,
  })

  settle(!!listError, isFetching)

  // Audit log integrity: the chain state, one verification (since the last
  // anchor, with the digest objects when a sink is set) and "anchor now".
  const { data: integrity, refetch: refetchIntegrity } = useQuery({
    queryKey: ['admin-audit-integrity'],
    queryFn: () => api.getAuditIntegrity(),
    staleTime: 30_000,
    refetchOnWindowFocus: false,
  })
  const [verifyReport, setVerifyReport] = useState<AuditVerifyReport | null>(null)
  // what the last "Anchor now" wrote
  const [anchored, setAnchored] = useState<AuditAnchor | null>(null)
  const [integrityError, setIntegrityError] = useState<string | null>(null)
  const verifyMutation = useMutation({
    mutationFn: () => api.adminAuditVerify({ anchors: !!integrity?.anchor_sink }),
    onSuccess: (rep) => {
      setVerifyReport(rep)
      setAnchored(null)
      setIntegrityError(null)
    },
    onError: (e) => setIntegrityError(failureText(e)),
  })
  const confirm = useConfirm()
  const anchorMutation = useMutation({
    mutationFn: () => api.adminAuditAnchor(),
    // the result line says what was written; the last verify's line is not this one's
    onSuccess: (anchor) => {
      setIntegrityError(null)
      setVerifyReport(null)
      setAnchored(anchor)
      refetchIntegrity()
    },
    onError: (e) => setIntegrityError(failureText(e)),
  })

  // the cluster filter: without the full cluster list (admin.clusters.list), the clusters the auditor reaches
  const everyCluster = usePermission().has('admin.clusters.list')
  const { data: clusters = [] } = useQuery({
    queryKey: ['clusters-all', everyCluster],
    queryFn: () => clustersApi.listClusters(!everyCluster),
    staleTime: 60_000,
  })

  const total = data?.total ?? 0
  const shown = data?.request ?? request
  const offset = shown.offset ?? 0
  // the answer's page size: a first-page block is cut at the rows that fit
  const limit = answerPageSize({ offset, limit: shown.limit ?? rowsPerPage }, rowsPerPage)
  const items: AuditLogEntry[] = (data?.items ?? []).slice(0, limit)
  const page = Math.floor(offset / limit) + 1
  const totalPages = Math.max(1, Math.ceil(total / limit))
  const hasRows = items.length > 0
  // once, in the render the rows first come in, so the row height is measured before that frame is painted (a count
  // from the estimate never shows); an empty answer later keeps the measured height
  if (hasRows && !rowsIn) setRowsIn(true)

  // The time range is typed as local YYYY-MM-DD HH:mm; the API takes RFC 3339,
  // the end minute up to its last instant (the API's until includes it).
  const typedRange = (text: string, end: boolean) => {
    if (!text.trim()) return { ok: true, iso: undefined }
    const d = parseTypedTime(text, true)
    return { ok: !!d, iso: d ? (end ? endOfMinuteISO(d) : d.toISOString()) : undefined }
  }
  const since = typedRange(sinceText, false)
  const until = typedRange(untilText, true)
  const rangeOk = since.ok && until.ok

  const applyFilter = () => {
    if (!rangeOk) return
    setFilter({ ...draft, since: since.iso, until: until.iso, offset: 0 })
    setExpandedId(null)
  }

  const resetFilter = () => {
    const next: AuditLogFilter = { offset: 0 }
    setDraft(next)
    setSinceText('')
    setUntilText('')
    setFilter(next)
    setExpandedId(null)
  }

  const goPage = (p: number) => {
    const newOffset = Math.max(0, (p - 1) * limit)
    setFilter(auditPageFilter(filter, newOffset, data, isPlaceholderData))
    setExpandedId(null)
  }

  // Refresh reads the rows written since: a new as_of, never a cached copy of
  // a page read without one.
  const refresh = () => {
    if (filter.as_of === undefined) {
      void refetch()
      return
    }
    void queryClient.invalidateQueries({ queryKey: ['admin-audit-logs'], refetchType: 'none' })
    setFilter({ ...filter, as_of: undefined })
  }

  // CSV of everything matching the applied filter (not just this page), the
  // rows the screen counts. Taken with the session cookie (hooks/useDownload), so a refusal says why here; the server
  // names the file.
  const exportCut = auditExportCut(data)
  const { start: startDownload, busy: downloading, failure: downloadFailure } = useDownload()
  const exportCsv = () => void startDownload('csv', auditExportHref(filter, filter.as_of ?? (isPlaceholderData ? undefined : data?.as_of)), 'audit-logs.csv')

  const resultBadge = (result: string) => {
    const [mark, tone] =
      result === 'success'
        ? (['✓', 'positive'] as const)
        : result === 'unknown'
          ? (['?', 'warning'] as const)
          : (['✕', 'critical'] as const)
    return (
      <Badge tone={tone}>
        {mark} {tr(`adminAudit.resultValue.${result}`, result)}
      </Badge>
    )
  }

  const fmtTime = (iso: string) => {
    return formatTime(iso)
  }

  return (
    <PageShell className="h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))]">
      <PageHead
        className="items-center shrink-0"
        title={tr('adminAudit.title', 'Audit Logs')}
        description={tr('adminAudit.subtitle', 'Every write and every sensitive read, with who did it')}
        actions={
          <>
            <ActionButton hcPrimary loading={!!downloading} onClick={exportCsv} disabled={!!downloading} data-testid="audit-export-csv">
              {tr('adminAudit.exportCsv', 'Export CSV')}
            </ActionButton>
            <ActionButton hcPrimary loading={isFetching} onClick={refresh} disabled={isFetching}>
              {tr('adminAudit.refresh', 'Refresh')}
            </ActionButton>
          </>
        }
      />

      <ActionFailure error={downloadFailure?.error} action="download" testId="audit-export-failed" className="shrink-0" />

      {integrity?.enabled && (
        <Card
          padding="sm"
          className="shrink-0 flex flex-wrap items-center gap-3 text-sm"
          data-testid="audit-integrity"
        >
          <span className="text-fg-neutral" title={tr('adminAudit.integrity.sealedTitle', 'Rows up to this number are chained by hash: a changed or removed row breaks the chain (Verify checks it)')}>
            {tr('adminAudit.integrity.sealed', 'Integrity: sealed through #{{seq}}', { seq: integrity.sealed_through_seq })}
            {integrity.unsealed_rows > 0 && (
              <span className="text-fg-neutral-subtle"> ({tr('adminAudit.integrity.unsealed', '{{n}} unsealed', { n: integrity.unsealed_rows })})</span>
            )}
          </span>
          <span className="text-fg-neutral-subtle" aria-hidden="true">·</span>
          <span className="text-fg-neutral" data-testid="audit-integrity-anchor-state" title={tr('adminAudit.integrity.anchorTitle', 'An anchor is a copy of the chain head written outside the database (the sink), so the chain can be checked against it')}>
            {integrity.last_anchor
              ? tr('adminAudit.integrity.lastAnchor', 'last anchor {{when}} (#{{seq}} → {{sink}})', {
                  when: formatTime(integrity.last_anchor.created_at),
                  seq: integrity.last_anchor.to_seq,
                  sink: integrity.last_anchor.sink,
                })
              : integrity.anchor_sink
                ? tr('adminAudit.integrity.noAnchorYet', 'no anchor yet ({{sink}})', { sink: integrity.anchor_sink })
                : tr('adminAudit.integrity.anchorOff', 'anchoring off (no sink)')}
          </span>
          <div className="ml-auto flex items-center gap-2">
            <ActionButton
              size="xsmall"
              loading={verifyMutation.isPending}
              onClick={() => verifyMutation.mutate()}
              disabled={verifyMutation.isPending}
              data-testid="audit-integrity-verify"
            >
              {tr('adminAudit.integrity.verify', 'Verify')}
            </ActionButton>
            {integrity.anchor_sink && (
              <ActionButton
                size="xsmall"
                loading={anchorMutation.isPending}
                onClick={async () => {
                  // it writes outside the database at once: say what and where before it runs
                  const ok = await confirm({
                    title: tr('adminAudit.integrity.anchorConfirmTitle', 'Anchor now'),
                    message: tr('adminAudit.integrity.anchorConfirm', 'Write the head of the hash chain to {{sink}} now? The anchor stays there and in the audit log; anchors are also written on their own schedule.', { sink: integrity.anchor_sink }),
                    confirmLabel: tr('adminAudit.integrity.anchorNow', 'Anchor now'),
                  })
                  if (ok) anchorMutation.mutate()
                }}
                disabled={anchorMutation.isPending}
                data-testid="audit-integrity-anchor"
                title={tr('adminAudit.integrity.anchorNowTitle', 'Write the head of the hash chain to the anchor sink now (it is also written on its own schedule)')}
              >
                {tr('adminAudit.integrity.anchorNow', 'Anchor now')}
              </ActionButton>
            )}
          </div>
          {(verifyReport || integrityError || anchored) && (
            <div className="basis-full text-xs" data-testid="audit-integrity-result">
              {integrityError ? (
                <span className="text-fg-critical">{integrityError}</span>
              ) : anchored ? (
                <span className="text-fg-positive" title={utcTitle(anchored.created_at) ?? undefined}>
                  {tr('adminAudit.integrity.anchored', '✓ anchored #{{from}}-#{{to}} ({{rows}} rows) → {{sink}} at {{when}}', {
                    from: anchored.from_seq,
                    to: anchored.to_seq,
                    rows: anchored.rows,
                    sink: anchored.sink,
                    when: formatTime(anchored.created_at),
                  })}
                </span>
              ) : verifyReport?.ok ? (
                <span className="text-fg-positive">
                  {tr('adminAudit.integrity.ok', '✓ #{{from}}–#{{to}}: {{rows}} rows intact, anchors matched: {{anchors}}', {
                    from: verifyReport.from_seq,
                    to: verifyReport.to_seq,
                    rows: verifyReport.rows,
                    anchors: verifyReport.anchors.length,
                  })}
                </span>
              ) : (
                <span className="text-fg-critical">
                  {tr('adminAudit.integrity.bad', '✗ #{{from}}–#{{to}}: {{reason}} at #{{seq}}', {
                    from: verifyReport?.from_seq,
                    to: verifyReport?.to_seq,
                    reason: verifyReport?.reason,
                    seq: verifyReport?.first_bad_seq ?? '',
                  })}
                </span>
              )}
            </div>
          )}
        </Card>
      )}

      {/* Filters */}
      <Card className="shrink-0">
        <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
          <Select
            label={tr('adminAudit.filter.service', 'Area')}
            value={draft.service ?? ''}
            onChange={(v) => setDraft({ ...draft, service: v || undefined })}
            options={SERVICES.map((s) => ({
              value: s,
              label: s ? tr(`adminAudit.area.${s}`, s) : tr('adminAudit.filter.any', 'All'),
            }))}
          />

          <div data-testid="audit-cluster-filter">
            <Select
              label={tr('adminAudit.filter.cluster', 'Cluster')}
              value={draft.cluster ?? ''}
              onChange={(v) => setDraft({ ...draft, cluster: v || undefined })}
              options={[
                { value: '', label: tr('adminAudit.filter.any', 'All') },
                ...clusters.map((c) => ({ value: c.id, label: c.display_name })),
              ]}
            />
          </div>

          <Field label={tr('adminAudit.filter.action', 'Action')}>
            {(ids) => (
              <TextField {...ids} placeholder="k8s.pod.delete" value={draft.action ?? ''} onChange={(e) => setDraft({ ...draft, action: e.target.value || undefined })} />
            )}
          </Field>

          <Field label={tr('adminAudit.filter.actor', 'User email')}>
            {(ids) => (
              <TextField {...ids} placeholder="user@example.com" value={draft.actor_email ?? ''} onChange={(e) => setDraft({ ...draft, actor_email: e.target.value || undefined })} />
            )}
          </Field>

          <Select
            label={tr('adminAudit.filter.result', 'Result')}
            value={draft.result ?? ''}
            onChange={(v) =>
              setDraft({
                ...draft,
                result: (v as 'success' | 'failure' | 'unknown' | '') || undefined,
              })
            }
            options={RESULTS.map((r) => ({
              value: r,
              label: r ? tr(`adminAudit.resultValue.${r}`, r) : tr('adminAudit.filter.any', 'All'),
            }))}
          />

          <Field label={tr('adminAudit.filter.namespace', 'Namespace')}>
            {(ids) => (
              <TextField {...ids} value={draft.namespace ?? ''} onChange={(e) => setDraft({ ...draft, namespace: e.target.value || undefined })} />
            )}
          </Field>

          <Field label={tr('adminAudit.filter.since', 'From')}>
            {({ id }) => <DateTextInput id={id} withTime value={sinceText} onChange={setSinceText} testId="audit-filter-since" />}
          </Field>

          <Field label={tr('adminAudit.filter.until', 'To')}>
            {({ id }) => <DateTextInput id={id} withTime edge="end" value={untilText} onChange={setUntilText} testId="audit-filter-until" />}
          </Field>
        </div>

        <div className="flex flex-wrap gap-2 mt-3">
          <ActionButton variant="brandSolid" size="xsmall" onClick={applyFilter} disabled={!rangeOk} prefixIcon={<Search className="w-4 h-4" />}>
            {tr('adminAudit.apply', 'Search')}
          </ActionButton>
          <ActionButton size="xsmall" onClick={resetFilter}>
            {tr('adminAudit.reset', 'Reset')}
          </ActionButton>
          <span className="ml-auto text-xs text-fg-neutral-muted self-center">
            {tr('adminAudit.total', '{{total}} entries', { total, count: total })}
            {exportCut && (
              <span className="text-fg-warning-contrast">
                {' · '}
                {tr('adminAudit.exportCut', 'The CSV holds the newest {{limit}} of these {{total}} (its limit); narrow the filter to export the rest.', exportCut)}
              </span>
            )}
          </span>
        </div>
      </Card>

      {/* Table */}
      {/* overflow-x-auto — 폭 좁은 모니터 (세로 모드 등) 에서 가로 스크롤 가능.
          table 의 min-w-[1000px] 로 컬럼이 너무 압축되지 않게 보장. */}
      <RefreshFailure failure={items.length ? failureOf(listError, errorUpdatedAt) : null} />
      <Card ref={containerRef} fill className="overflow-hidden">
        <div ref={bodyRef} className="overflow-x-auto flex-1 min-h-0">
        <Table size="dense" className="!text-sm leading-4 [&_tr>*]:py-2" minWidth={1000}>
          <TableHead ref={theadRef}>
            <tr>
              <Th>{tr('adminAudit.col.time', 'Time')}</Th>
              <Th>{tr('adminAudit.col.actor', 'User')}</Th>
              <Th>{tr('adminAudit.col.service', 'Area')}</Th>
              <Th>{tr('adminAudit.col.action', 'Action')}</Th>
              <Th>{tr('adminAudit.col.target', 'Target')}</Th>
              <Th>{tr('adminAudit.col.namespace', 'Namespace')}</Th>
              <Th>{tr('adminAudit.col.result', 'Result')}</Th>
              <Th />
            </tr>
          </TableHead>
          <TableBody divided={false}>
            {isLoading && <TableSkeletonRows columns={COLUMNS} label={tr('adminAudit.loading', 'Loading…')} />}
            {!isLoading && items.length === 0 && (
              <TableEmptyRow colSpan={COLUMNS} resource="admin-audit" searching error={listError} onRetry={() => void refetch()} className="px-3 py-6 text-center text-fg-neutral-muted" />
            )}
            {items.map((entry, idx) => (
              <AuditRow
                key={entry.ID}
                rowRef={idx === 0 ? firstRowRef : undefined}
                entry={entry}
                expanded={expandedId === entry.ID}
                onToggle={() => setExpandedId(expandedId === entry.ID ? null : entry.ID)}
                resultBadge={resultBadge}
                fmtTime={fmtTime}
                onPlay={(id) => setPlaying({ id, title: `${entry.ActorEmail ?? ''} · ${entry.Action} · ${entry.TargetID ?? ''} · ${fmtTime(entry.CreatedAt)}` })}
                playLabel={tr('adminAudit.playRecording', 'Play recording')}
              />
            ))}
          </TableBody>
          <TableFillerRows count={rowsPerPage - items.length} columnCount={COLUMNS} cellClassName="py-2" />
        </Table>
        </div>
        <ListPager columnsId="admin/audit" currentPage={page} totalPages={totalPages} total={total} rowsPerPage={limit} onPageChange={goPage} testId="audit-pager" />
      </Card>
      {playing && <RecordingPlayerModal recordingId={playing.id} title={playing.title} onClose={() => setPlaying(null)} />}
    </PageShell>
  )
}

// recording_id is set on k8s.pod.exec / k8s.node.shell rows when the
// terminal was recorded.
function recordingIdOf(entry: AuditLogEntry): string | null {
  const after = entry.After as Record<string, unknown> | null | undefined
  const id = after && typeof after === 'object' ? after['recording_id'] : null
  return typeof id === 'string' && id ? id : null
}

interface AuditRowProps {
  entry: AuditLogEntry
  // the first row's, measured for the rows that fit (useAdaptiveTable)
  rowRef?: React.Ref<HTMLTableRowElement>
  expanded: boolean
  onToggle: () => void
  resultBadge: (result: string) => React.ReactNode
  fmtTime: (iso: string) => string
  onPlay: (recordingId: string) => void
  playLabel: string
}

export function AuditRow({ entry, rowRef, expanded, onToggle, resultBadge, fmtTime, onPlay, playLabel }: AuditRowProps) {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string) => t(key, { defaultValue: fallback })
  // kubectl's kind/name form: a bare ID such as a role's "589" says nothing without its type
  const targetDisplay = entry.TargetEmail
    || (entry.TargetID ? (entry.TargetType ? `${entry.TargetType}/${entry.TargetID}` : entry.TargetID) : entry.TargetType)
    || '-'
  const recordingId = recordingIdOf(entry)

  return (
    <>
      <tr
        ref={rowRef}
        className={`border-t border-stroke-neutral-subtle hover:bg-bg-layer-default/50 cursor-pointer ${
          entry.Result === 'failure' ? 'bg-bg-critical-deep/20' : ''
        }`}
        {...openOnPress(onToggle)}
      >
        <Td className="text-fg-neutral whitespace-nowrap" title={utcTitle(entry.CreatedAt)}>{fmtTime(entry.CreatedAt)}</Td>
        <Td className="text-fg-neutral"><span className="block max-w-[170px] truncate" title={entry.ActorEmail || undefined}>{entry.ActorEmail || '-'}</span></Td>
        <Td className="text-fg-neutral" title={entry.Service || undefined}>{entry.Service ? tr(`adminAudit.area.${entry.Service}`, entry.Service) : '-'}</Td>
        <Td className="font-mono text-xs text-fg-neutral">{entry.Action}</Td>
        <Td className="text-fg-neutral"><span className="block max-w-[190px] truncate" title={targetDisplay}>{targetDisplay}</span></Td>
        <Td className="text-fg-neutral-muted"><span className="block max-w-[120px] truncate" title={entry.Namespace || undefined}>{entry.Namespace || '-'}</span></Td>
        <Td>
          {resultBadge(entry.Result || 'success')}
          {recordingId && (
            <ActionButton
              size="xsmall"
              onClick={(e) => { e.stopPropagation(); onPlay(recordingId) }}
              title={playLabel}
              aria-label={playLabel}
              data-testid={`audit-play-${recordingId}`}
              className="ml-2"
            >
              <Play className="w-3 h-3" />
            </ActionButton>
          )}
        </Td>
        <Td className="text-fg-neutral-muted text-right">
          {/* aria-expanded belongs on a control, not a row outside a treegrid. The row keeps the Tab stop and the keys,
              and the click goes up to it. */}
          <IconButton
            size="tiny"
            tabIndex={-1}
            className="align-middle"
            aria-expanded={expanded}
            aria-label={tr('adminAudit.rowDetails', 'Details')}
            icon={expanded ? <ChevronUp className="w-4 h-4 inline" /> : <ChevronDown className="w-4 h-4 inline" />}
          />
        </Td>
      </tr>
      {expanded && (
        <tr className="bg-bg-layer-basement/60">
          <td colSpan={8} className="px-4 py-3">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <div>
                <div className="text-fg-neutral-muted mb-1">{tr('adminAudit.detail.httpContext', 'HTTP context')}</div>
                <dl className="grid grid-cols-[100px_1fr] gap-y-1 text-fg-neutral [&_dt]:text-fg-neutral-muted">
                  <dt className="text-fg-neutral-subtle">IP</dt>
                  <dd>{entry.RequestIP || '-'}</dd>
                  <dt className="text-fg-neutral-subtle">User-Agent</dt>
                  <dd className="min-w-0 break-all">{entry.UserAgent || '-'}</dd>
                  <dt className="text-fg-neutral-subtle">Request-ID</dt>
                  <dd className="min-w-0 break-all font-mono">{entry.RequestID || '-'}</dd>
                  <dt className="text-fg-neutral-subtle">Path</dt>
                  <dd className="font-mono break-all">{entry.Path || '-'}</dd>
                  <dt className="text-fg-neutral-subtle">{tr('adminAudit.filter.cluster', 'Cluster')}</dt>
                  <dd>{entry.Cluster || '-'}</dd>
                  <dt className="text-fg-neutral-subtle">{tr('adminAudit.detail.targetType', 'TargetType')}</dt>
                  <dd>{entry.TargetType || '-'}</dd>
                </dl>
              </div>
              <div>
                {entry.Error && (
                  <div className="mb-2">
                    <div className="text-fg-critical mb-1">{tr('adminAudit.detail.error', 'Error')}</div>
                    <Callout tone="critical" className="break-all font-mono">
                      {entry.Error}
                    </Callout>
                  </div>
                )}
                {entry.Before !== undefined && entry.Before !== null && (
                  <div className="mb-2">
                    <div className="text-fg-neutral-muted mb-1">{tr('adminAudit.detail.before', 'Before')}</div>
                    <Box padding="sm">
                      <pre className="text-fg-neutral overflow-auto max-h-48">{JSON.stringify(entry.Before, null, 2)}</pre>
                    </Box>
                  </div>
                )}
                {entry.After !== undefined && entry.After !== null && (
                  <div>
                    <div className="text-fg-neutral-muted mb-1">{tr('adminAudit.detail.after', 'After')}</div>
                    <Box padding="sm">
                      <pre className="text-fg-neutral overflow-auto max-h-48">{JSON.stringify(entry.After, null, 2)}</pre>
                    </Box>
                  </div>
                )}
              </div>
            </div>
          </td>
        </tr>
      )}
    </>
  )
}
