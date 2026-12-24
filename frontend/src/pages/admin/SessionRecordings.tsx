import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Film, Play, RefreshCw } from '@/components/ui/icons'

import { api } from '@/services/api'
import type { SessionRecording } from '@/services/api/recordings'
import { ActionButton } from '@/components/ui/ActionButton'
import { Badge } from '@/components/ui/Badge'
import type { Tone } from '@/components/ui/badgeTone'
import { Callout } from '@/components/ui/Callout'
import { Card } from '@/components/ui/Card'
import { Field } from '@/components/ui/Field'
import { PageHead } from '@/components/ui/PageHead'
import PageShell from '@/components/ui/PageShell'
import Select from '@/components/ui/Select'
import { Table, TableBody, TableFillerRows, TableHead, TableSkeletonRows, Th } from '@/components/ui/Table'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import { ListPager } from '@/components/ui/TablePagination'
import { TextField } from '@/components/ui/TextField'
import RecordingPlayerModal from '@/components/RecordingPlayerModal'
import { useFailedHold } from '../alerts/useFailedHold'
import { useAdaptiveTable } from '@/hooks/useAdaptiveTable'
import { formatWhen } from './accessRequestFormat'
import { utcTitle } from '@/utils/time'
import { answerPageSize, serverPageRead } from '@/utils/fitServerPage'
import { keepSameRead } from '@/utils/keepSameRead'
import { RefreshFailure } from '@/components/RefreshFailure'
import { failureOf } from '@/hooks/useRefresh'
import { everyUntilRefused } from '@/services/queryDefaults'

// Admin → Session recordings: recorded pod exec / node shell terminals (the
// output the user saw). Opening one replays it; every read is audited.

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1 << 20) return `${(n / 1024).toFixed(1)} KiB`
  return `${(n / (1 << 20)).toFixed(1)} MiB`
}

const COLUMNS = 8

// An interrupted recording keeps only what was uploaded before the server
// stopped; the rest was written to a spool file that is gone.
function keptBytes(r: SessionRecording): number {
  return r.status === 'interrupted' ? r.uploaded_bytes : r.bytes || r.uploaded_bytes
}

function targetText(r: SessionRecording): string {
  return `${r.namespace ? `${r.namespace}/` : ''}${r.target}${r.container ? ` (${r.container})` : ''}`
}

// A kind this page does not know is shown as it came, never as a node shell.
function recordingKindLabel(kind: string, tr: (key: string, fallback: string) => string): string {
  switch (kind) {
    case 'exec': return tr('recordings.kind.exec', 'Pod exec')
    case 'node-shell': return tr('recordings.kind.nodeShell', 'Node shell')
    case 'attach': return tr('recordings.kind.attach', 'Attach')
    case 'pod-debug': return tr('recordings.kind.podDebug', 'Debug')
    default: return kind
  }
}

export default function SessionRecordings() {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, opts?: Record<string, unknown>) => t(key, { defaultValue: fallback, ...opts })
  const [user, setUser] = useState('')
  const [kind, setKind] = useState('')
  const [applied, setApplied] = useState({ user: '', kind: '' })
  // the first row on screen: a new rows per page (Fit or a choice) shows the page that holds it
  const [firstRow, setFirstRow] = useState(0)
  const [playing, setPlaying] = useState<SessionRecording | null>(null)

  // the first row's height is measured once rows have come (recalculationKey)
  const [rowsIn, setRowsIn] = useState(false)
  const { containerRef, bodyRef, theadRef, firstRowRef, rowsPerPage: fitted, fit } = useAdaptiveTable({ rowHeight: 41, recalculationKey: String(rowsIn) })
  const { perPage: rowsPerPage, settle } = useFailedHold(fitted)
  const page = Math.floor(firstRow / rowsPerPage) + 1
  // with Fit the first page is one block cut at the rows that fit (utils/fitServerPage), so opening the list is one read
  const read = serverPageRead(page, rowsPerPage, fit)

  const { data: config } = useQuery({ queryKey: ['recordings', 'config'], queryFn: api.getRecordingsConfig, staleTime: 60_000 })
  // The server counts the matches (X-Kubeast-Total). The rows on screen stay while another page or page size loads,
  // with the range and rows per page they are; another user or kind waits for its own answer.
  const listKey = ['recordings', 'list', applied, page, read]
  const { data, isLoading, refetch, isFetching, error: listError, errorUpdatedAt } = useQuery({
    queryKey: listKey,
    queryFn: async () => ({ page, limit: read.limit, ...(await api.listRecordings({ ...applied, ...read })) }),
    placeholderData: keepSameRead(listKey, [3, 4]),
    refetchInterval: everyUntilRefused(15_000),
  })
  settle(!!listError, isFetching)
  const total = data?.total ?? 0
  const shownPage = data?.page ?? page
  // the answer's page size: a first-page block is cut at the rows that fit
  const shownLimit = data ? answerPageSize({ offset: (data.page - 1) * data.limit, limit: data.limit }, rowsPerPage) : rowsPerPage
  const rows = (data?.items ?? []).slice(0, shownLimit)
  const hasRows = rows.length > 0
  // once, in the render the rows first come in, so the row height is measured before that frame is painted
  if (hasRows && !rowsIn) setRowsIn(true)

  const statusTones: Record<string, Tone> = {
    recording: 'informative',
    uploading: 'warning',
    uploaded: 'positive',
    interrupted: 'critical',
  }

  return (
    <PageShell className="h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))]">
      <PageHead
        className="items-start gap-3 shrink-0"
        title={<span className="flex items-center gap-2"><Film className="w-6 h-6 text-fg-neutral-muted" />{tr('recordings.title', 'Session Recordings')}</span>}
        description={tr('recordings.subtitle', 'What users saw in pod exec and node shell terminals. Opening a recording is audited.')}
        actions={
          <ActionButton variant="brandSolid" hcPrimary onClick={() => refetch()} loading={isFetching}>
            <RefreshCw className="w-4 h-4" /> {tr('recordings.refresh', 'Refresh')}
          </ActionButton>
        }
      />

      {config && !config.enabled && (
        <Callout tone="warning" className="shrink-0" data-testid="recordings-disabled">
          {tr('recordings.disabled', 'Session recording is off on this installation (sessionRecording.enabled). Earlier recordings stay listed.')}
        </Callout>
      )}

      <RefreshFailure failure={rows.length ? failureOf(listError, errorUpdatedAt) : null} />
      <Card {...{ ref: containerRef }} data-list-tall-head="" fill>
        <div className="flex flex-wrap items-end gap-3 mb-4 shrink-0">
          <Field label={tr('recordings.filter.user', 'User')}>
            {(ids) => (
              <TextField
                {...ids}
                size="small"
                value={user}
                onChange={(e) => setUser(e.target.value)}
                placeholder="user@example.com"
                className="w-60"
              />
            )}
          </Field>
          <div className="w-44">
            <Select
              size="small"
              label={tr('recordings.filter.kind', 'Kind')}
              value={kind}
              onChange={setKind}
              options={[
                { value: '', label: tr('recordings.kind.all', 'All') },
                { value: 'exec', label: tr('recordings.kind.exec', 'Pod exec') },
                { value: 'node-shell', label: tr('recordings.kind.nodeShell', 'Node shell') },
                { value: 'attach', label: tr('recordings.kind.attach', 'Attach') },
                { value: 'pod-debug', label: tr('recordings.kind.podDebug', 'Debug') },
              ]}
            />
          </div>
          <ActionButton
            variant="brandSolid"
            size="small"
            onClick={() => {
              setApplied({ user: user.trim(), kind })
              setFirstRow(0)
            }}
          >
            {tr('recordings.filter.apply', 'Search')}
          </ActionButton>
        </div>

        <div ref={bodyRef} className="overflow-x-auto flex-1 min-h-0">
          <Table data-testid="recordings-table">
            <TableHead ref={theadRef}>
              <tr>
                <Th>{tr('recordings.col.started', 'Started')}</Th>
                <Th>{tr('recordings.col.user', 'User')}</Th>
                <Th>{tr('recordings.col.kind', 'Kind')}</Th>
                <Th>{tr('recordings.col.target', 'Target')}</Th>
                <Th>{tr('recordings.col.cluster', 'Cluster')}</Th>
                <Th align="right">{tr('recordings.col.size', 'Size')}</Th>
                <Th>{tr('recordings.col.status', 'Status')}</Th>
                <Th />
              </tr>
            </TableHead>
            <TableBody>
              {isLoading ? (
                <TableSkeletonRows columns={COLUMNS} label={tr('recordings.loading', 'Loading…')} />
              ) : rows.length === 0 ? (
                <TableEmptyRow colSpan={COLUMNS} resource="recordings" error={listError} onRetry={() => void refetch()} />
              ) : (
                rows.map((r, idx) => (
                  <tr key={r.id} ref={idx === 0 ? firstRowRef : undefined} data-testid={`recording-row-${r.id}`}>
                    <td className="px-4 py-2 text-fg-neutral whitespace-nowrap" title={utcTitle(r.started_at)}>{formatWhen(r.started_at)}</td>
                    <td className="px-4 py-2 text-fg-neutral"><span className="block max-w-[200px] truncate" title={r.user_email || undefined}>{r.user_email || '-'}</span></td>
                    <td className="px-4 py-2 text-fg-neutral">{recordingKindLabel(r.kind, tr)}</td>
                    <td className="px-4 py-2 font-mono text-xs text-fg-neutral">
                      <span className="block max-w-[280px] truncate" title={targetText(r)}>{targetText(r)}</span>
                    </td>
                    <td className="px-4 py-2 text-fg-neutral">{r.cluster}</td>
                    <td
                      className="px-4 py-2 text-right text-fg-neutral"
                      title={keptBytes(r) < r.bytes ? tr('recordings.sizeKept', '{{kept}} kept of {{recorded}} recorded', { kept: formatBytes(keptBytes(r)), recorded: formatBytes(r.bytes) }) : undefined}
                    >
                      {formatBytes(keptBytes(r))}
                      {r.truncated && <span className="ml-1 text-fg-warning-contrast" title={tr('recordings.truncated', 'Recording stopped at the size limit.')}>✂</span>}
                    </td>
                    <td className="px-4 py-2">
                      <Badge
                        tone={statusTones[r.status]}
                        title={
                          r.status === 'interrupted'
                            ? r.parts === 0
                              ? tr('recordings.interruptedNothing', 'The server stopped before the first part was uploaded: nothing to play.')
                              : tr('recordings.interruptedPartial', 'The server stopped during the recording: only the parts uploaded before are kept.')
                            : r.last_error
                              ? tr('recordings.lastError', 'Last error: {{error}}', { error: r.last_error })
                              : undefined
                        }
                      >
                        {tr(`recordings.status.${r.status}`, r.status)}
                      </Badge>
                    </td>
                    <td className="px-4 py-2 text-right">
                      <ActionButton
                        size="xsmall"
                        disabled={r.parts === 0}
                        onClick={() => setPlaying(r)}
                        data-testid={`recording-play-${r.id}`}
                      >
                        <Play className="w-3.5 h-3.5" /> {tr('recordings.play', 'Play')}
                      </ActionButton>
                    </td>
                  </tr>
                ))
              )}
            </TableBody>
            <TableFillerRows count={rowsPerPage - rows.length} columnCount={COLUMNS} cellClassName="py-2" />
          </Table>
        </div>

        <ListPager
          columnsId="admin/session-recordings"
          currentPage={shownPage}
          totalPages={Math.max(1, Math.ceil(total / shownLimit))}
          total={total}
          rowsPerPage={shownLimit}
          onPageChange={(p) => setFirstRow((p - 1) * shownLimit)}
          testId="recordings-pager"
        />
      </Card>

      {playing && (
        <RecordingPlayerModal
          recordingId={playing.id}
          title={`${playing.user_email ?? ''} · ${playing.namespace ? playing.namespace + '/' : ''}${playing.target} · ${playing.cluster} · ${formatWhen(playing.started_at)}`}
          onClose={() => setPlaying(null)}
        />
      )}
    </PageShell>
  )
}
