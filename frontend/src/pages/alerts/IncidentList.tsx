import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Bot } from '@/components/ui/icons'

import { ActionButton } from '@/components/ui/ActionButton'
import { Badge } from '@/components/ui/Badge'
import { Card } from '@/components/ui/Card'
import { Checkbox } from '@/components/ui/Checkbox'
import { LinkButton } from '@/components/ui/LinkButton'
import { LoadingSection } from '@/components/ui/LoadingSection'
import { ResultSection } from '@/components/ui/ResultSection'
import Select from '@/components/ui/Select'
import { Table, TableBody, TableHead, TableSkeletonRows, Th } from '@/components/ui/Table'
import { api } from '@/services/api'
import type { AlertIncidentDetail, AlertIncidentSummary, AlertInboxItem } from '@/services/api/alertInbox'
import { useAIContext } from '@/hooks/useAIContext'
import { incidentsLayer } from './incidentsLayer'
import { alertsSinceText, canInvestigateAgain, investigateIncidentView, mergeTargets, sortIncidents } from '@/utils/alertIncidents'
import { investigateErrorText } from '@/utils/investigateNow'
import { severityClass } from '@/utils/investigationFormat'
import { failureText } from '@/utils/failureText'
import { formatAge, formatTime, utcTitle } from '@/utils/time'
import { openOnPress } from '@/components/openOnPress'

// The incidents view of the Alerts inbox: alerts of the cluster grouped as one problem. The server groups them by a
// fixed rule; an alert only suggested to an incident is not one of its alerts until a person accepts it here. Every
// change is audited server-side (alert.incident.update). Shown only while the inbox itself is on.

export default function IncidentList({ cluster, onOpenAlert }: { cluster: string; onOpenAlert: (id: string) => void }) {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, opts?: Record<string, unknown>) => t(key, { defaultValue: fallback, ...opts })
  const queryClient = useQueryClient()
  const [openId, setOpenId] = useState<string | null>(null)
  const [showClosed, setShowClosed] = useState(false)
  // closed ones are asked for only when shown, so they do not push open ones past the list's limit
  const state = showClosed ? '' : 'open'
  const listKey = ['alert-inbox', 'incidents', cluster, ...(showClosed ? ['all'] : [])]
  const { data, isLoading, error, errorUpdatedAt } = useQuery({
    queryKey: listKey,
    queryFn: () => api.listAlertIncidents(cluster, state),
    refetchInterval: 15000,
  })
  const items = sortIncidents(data?.items ?? [])
  const total = data?.total ?? 0
  const shown = items.filter((i) => showClosed || i.state === 'open')

  // with no earlier answer a failed read is the table's failure line; with one the rows stay and a line says the refresh failed
  const refreshAt = error && data ? formatTime(new Date(errorUpdatedAt || Date.now()).toISOString()) : null
  useAIContext(incidentsLayer({ cluster, items: data ? items : undefined, total, openOnly: !showClosed, error }), [data, error, cluster, showClosed])

  const refresh = () => void queryClient.invalidateQueries({ queryKey: ['alert-inbox'] })

  return (
    <Card fill className="overflow-auto" data-testid="alert-incidents">
      <div className="flex items-center justify-between gap-3 px-4 py-3 text-sm text-fg-neutral-muted">
        <span>{tr('alertIncidents.subtitle', 'Alerts that belong to one problem, grouped by the same Alertmanager group, or suggested when they start close together on the same workload.')}</span>
        <Checkbox className="whitespace-nowrap" checked={showClosed} onCheckedChange={setShowClosed} label={tr('alertIncidents.showClosed', 'Show closed')} data-testid="incident-show-closed" />
      </div>
      {refreshAt && <p role="alert" className="px-4 pb-2 text-sm text-fg-critical break-words" data-testid="incident-refresh-failed">{tr('common.refreshFailed', 'Refresh failed at {{time}}: {{reason}}', { time: refreshAt, reason: failureText(error) })}</p>}
      {total > items.length && (
        <p className="px-4 pb-2 text-sm text-fg-warning-contrast" data-testid="incident-list-cut">
          {tr('alertIncidents.listCut', 'Only the {{listed}} most recently updated of {{total}} incidents are listed.', { listed: items.length, total })}
        </p>
      )}
      <Table fixed minWidth={640}>
        <TableHead>
          <tr>
            <Th>{tr('alertIncidents.col.incident', 'Incident')}</Th>
            <Th align="right" width={90}>{tr('alertIncidents.col.alerts', 'Alerts')}</Th>
            <Th width={110}>{tr('alertIncidents.col.severity', 'Severity')}</Th>
            <Th width={100}>{tr('alertIncidents.col.first', 'First')}</Th>
            <Th width={100}>{tr('alertIncidents.col.last', 'Last')}</Th>
          </tr>
        </TableHead>
        <TableBody>
          {shown.map((i) => (
            <IncidentRow key={i.id} item={i} open={openId === i.id} onToggle={() => setOpenId(openId === i.id ? null : i.id)}
              siblings={items} onOpenAlert={onOpenAlert} onChanged={refresh} tr={tr} />
          ))}
          {isLoading && <TableSkeletonRows columns={5} label={tr('common.loading', 'Loading…')} />}
          {!isLoading && shown.length === 0 && (
            <tr><td colSpan={5}>
              <ResultSection size="small" tone={error ? 'critical' : 'neutral'} title={error ? failureText(error) : showClosed ? tr('alertIncidents.empty', 'No incidents: no alerts have been grouped.') : tr('alertIncidents.emptyOpen', 'No open incidents.')} data-testid="incident-empty" />
            </td></tr>
          )}
        </TableBody>
      </Table>
    </Card>
  )
}

function IncidentRow({ item, open, onToggle, siblings, onOpenAlert, onChanged, tr }: {
  item: AlertIncidentSummary
  open: boolean
  onToggle: () => void
  siblings: AlertIncidentSummary[]
  onOpenAlert: (id: string) => void
  onChanged: () => void
  tr: (k: string, f: string, o?: Record<string, unknown>) => string
}) {
  return (
    <>
      <tr className="text-fg-neutral hover:bg-bg-layer-default/60 cursor-pointer" {...openOnPress(onToggle)} data-testid={`incident-row-${item.id}`}>
        <td className="py-3 px-4">
          <span className="block truncate font-medium text-fg-neutral" title={item.title}>{item.title || '-'}</span>
          {item.state === 'resolved' && <span className="text-xs text-fg-neutral-muted">{tr('alertIncidents.closed', 'Closed')}</span>}
          {item.suggested_count > 0 && (
            <Badge tone="warning" className="ml-2" data-testid="incident-suggested-chip">
              {tr('alertIncidents.suggestedChip', '{{count}} suggested', { count: item.suggested_count })}
            </Badge>
          )}
        </td>
        <td className="py-3 px-4 text-right">{item.alert_count}</td>
        <td className={`py-3 px-4 text-xs ${severityClass[item.top_severity] ?? 'text-fg-neutral-muted'}`}>{item.top_severity || '-'}</td>
        <td className="py-3 px-4 text-xs whitespace-nowrap" title={item.first_at ? utcTitle(item.first_at) : undefined}>{item.first_at ? formatAge(item.first_at) : '-'}</td>
        <td className="py-3 px-4 text-xs whitespace-nowrap" title={item.last_at ? utcTitle(item.last_at) : undefined}>{item.last_at ? formatAge(item.last_at) : '-'}</td>
      </tr>
      {open && (
        <tr>
          <td colSpan={5} className="bg-bg-layer-basement/40 px-4 py-3">
            <IncidentDetail id={item.id} siblings={siblings} onOpenAlert={onOpenAlert} onChanged={onChanged} tr={tr} />
          </td>
        </tr>
      )}
    </>
  )
}

function IncidentDetail({ id, siblings, onOpenAlert, onChanged, tr }: {
  id: string
  siblings: AlertIncidentSummary[]
  onOpenAlert: (id: string) => void
  onChanged: () => void
  tr: (k: string, f: string, o?: Record<string, unknown>) => string
}) {
  const queryClient = useQueryClient()
  const key = ['alert-inbox', 'incident', id]
  const { data, error } = useQuery({ queryKey: key, queryFn: () => api.getAlertIncident(id), refetchInterval: 15000 })
  const [mergeInto, setMergeInto] = useState('')
  const [problem, setProblem] = useState('')
  const done = (next: AlertIncidentDetail) => {
    queryClient.setQueryData(key, next)
    setProblem('')
    onChanged()
  }
  const failed = (e: unknown) => setProblem(failureText(e))
  const member = useMutation({
    mutationFn: ({ alertId, op }: { alertId: string; op: 'accept' | 'reject' | 'remove' }) => api.setAlertIncidentMembership(alertId, op),
    onSuccess: done, onError: failed,
  })
  const close = useMutation({ mutationFn: (reopen: boolean) => api.closeAlertIncident(id, reopen), onSuccess: done, onError: failed })
  const merge = useMutation({
    mutationFn: (into: string) => api.mergeAlertIncident(id, into),
    onSuccess: () => { setProblem(''); onChanged() }, onError: failed,
  })
  const investigate = useMutation({
    mutationFn: (again: boolean) => api.investigateAlertIncident(id, again),
    onSuccess: done, onError: (e) => setProblem(investigateErrorText(e, tr)),
  })
  if (!data) return error ? <span className="text-fg-neutral-muted">{failureText(error)}</span> : <LoadingSection size={24} label={tr('common.loading', 'Loading…')} />
  const view = investigateIncidentView(data.investigate_now, tr)
  const since = alertsSinceText(data.investigation, tr)
  const targets = mergeTargets(siblings, id)
  const busy = member.isPending || close.isPending || merge.isPending || investigate.isPending
  const alertLine = (a: AlertInboxItem, actions: React.ReactNode) => (
    <li key={a.id} className="flex items-center gap-3 py-1" data-testid={`incident-alert-${a.id}`}>
      <LinkButton onClick={() => onOpenAlert(a.id)} className="min-w-0 flex-1 truncate text-left" title={a.alertname}>
        {a.alertname || '-'}{a.namespace ? ` · ${a.namespace}` : ''}
      </LinkButton>
      <span className={`text-xs ${severityClass[a.severity] ?? 'text-fg-neutral-muted'}`}>{a.severity || '-'}</span>
      <span className="text-xs text-fg-neutral-muted">{tr(`alertInbox.status.${a.status}`, a.status)}</span>
      {actions}
    </li>
  )
  return (
    <div className="space-y-3 text-sm" data-testid="incident-detail">
      <ul className="divide-y divide-stroke-neutral-subtle/60">
        {data.alerts.map((a) => alertLine(a, data.state === 'open' && (
          <ActionButton size="xsmall" disabled={busy} data-testid="incident-remove"
            onClick={() => member.mutate({ alertId: a.id, op: 'remove' })}>{tr('alertIncidents.remove', 'Take out')}</ActionButton>
        )))}
      </ul>
      {data.suggested.length > 0 && (
        <div>
          <p className="mb-1 text-xs text-fg-warning-contrast">{tr('alertIncidents.suggestedHead', 'Suggested: started close to these, on the same workload. Not part of the incident until accepted.')}</p>
          <ul className="divide-y divide-stroke-neutral-subtle/60">
            {data.suggested.map((a) => alertLine(a, (
              <>
                <ActionButton size="xsmall" disabled={busy} data-testid="incident-accept" onClick={() => member.mutate({ alertId: a.id, op: 'accept' })}>{tr('alertIncidents.accept', 'Add')}</ActionButton>
                <ActionButton size="xsmall" disabled={busy} data-testid="incident-reject" onClick={() => member.mutate({ alertId: a.id, op: 'reject' })}>{tr('alertIncidents.reject', 'Not related')}</ActionButton>
              </>
            )))}
          </ul>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {view.show && (
          <ActionButton size="xsmall" loading={investigate.isPending} disabled={!view.enabled || busy} data-testid="incident-investigate"
            onClick={() => investigate.mutate(false)} prefixIcon={<Bot className="w-4 h-4" />}>
            {tr('alertIncidents.investigate', 'Investigate incident')}
          </ActionButton>
        )}
        {canInvestigateAgain(data.investigate_now, data.investigation?.status) && (
          <ActionButton size="xsmall" loading={investigate.isPending} disabled={busy} data-testid="incident-investigate-again"
            onClick={() => investigate.mutate(true)} prefixIcon={<Bot className="w-4 h-4" />}>
            {tr('alertIncidents.investigateAgain', 'Investigate again')}
          </ActionButton>
        )}
        {view.show && view.note &&<span className="text-xs text-fg-neutral-muted">{view.note}</span>}
        {data.investigation && (
          <span className="text-xs text-fg-neutral" data-testid="incident-investigation-status">
            {tr('alertIncidents.investigation', 'Investigation: {{status}}', { status: tr(`investigations.status.${data.investigation.status}`, data.investigation.status) })}
          </span>
        )}
        {since && <span className="text-xs text-fg-warning-contrast" data-testid="incident-investigation-since">{since}</span>}
        <ActionButton size="xsmall" loading={close.isPending} className="ml-auto" disabled={busy} data-testid="incident-close" onClick={() => close.mutate(data.state !== 'open')}>
          {data.state === 'open' ? tr('alertIncidents.close', 'Close incident') : tr('alertIncidents.reopen', 'Reopen')}
        </ActionButton>
        {data.state === 'open' && targets.length > 0 && (
          <>
            <Select
              className="w-64 max-w-full"
              size="xsmall"
              wrap
              placement="auto"
              testId="incident-merge-select"
              ariaLabel={tr('alertIncidents.mergeInto', 'Merge into')}
              value={mergeInto}
              onChange={setMergeInto}
              options={[{ value: '', label: tr('alertIncidents.mergeInto', 'Merge into') }, ...targets.map((o) => ({ value: o.id, label: o.title }))]}
            />
            <ActionButton size="xsmall" loading={merge.isPending} disabled={busy || !mergeInto} data-testid="incident-merge" onClick={() => merge.mutate(mergeInto)}>{tr('alertIncidents.merge', 'Merge')}</ActionButton>
          </>
        )}
      </div>
      {problem && <p className="text-xs text-fg-critical-contrast" data-testid="incident-problem">{problem}</p>}
    </div>
  )
}
