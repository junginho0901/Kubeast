import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Bot, Loader2 } from 'lucide-react'

import { api } from '@/services/api'
import type { AlertIncidentDetail, AlertIncidentSummary, AlertInboxItem } from '@/services/api/alertInbox'
import { useAIContext } from '@/hooks/useAIContext'
import { canInvestigateAgain, investigateIncidentView, mergeTargets, sortIncidents } from '@/utils/alertIncidents'
import { investigateErrorText } from '@/utils/investigateNow'
import { severityClass } from '@/utils/investigationFormat'
import { failureText } from '@/utils/failureText'
import { RefreshFailure } from '@/components/RefreshFailure'
import { failureOf } from '@/hooks/useRefresh'
import { classifyReadFailure, failureFields } from '@/utils/aiContext/readFailure'
import { formatAge, utcTitle } from '@/utils/time'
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
  const listKey = ['alert-inbox', 'incidents', cluster]
  const { data, isLoading, error, errorUpdatedAt } = useQuery({
    queryKey: listKey,
    queryFn: () => api.listAlertIncidents(cluster),
    refetchInterval: 15000,
  })
  const items = sortIncidents(data ?? [])
  const shown = items.filter((i) => showClosed || i.state === 'open')

  // The screen says the failure when it has no row to show and an error; the chat is told the same, not a count of none.
  // Rows held beside a failed re-read go with the failure. The layer has its own source: the inbox's screen data is the
  // page's one `base`, and a second `base` is dropped.
  useAIContext(error && shown.length === 0 ? {
    source: 'IncidentList',
    summary: `incidents: the read ${classifyReadFailure(error).refused ? 'was refused' : 'could not be made'}`,
    data: { cluster, ...failureFields('incidents', error) },
  } : data ? {
    source: 'IncidentList',
    summary: `incidents: ${items.filter((i) => i.state === 'open').length} open of ${items.length}`,
    data: {
      cluster,
      incidents: items.slice(0, 50).map((i) => ({
        title: i.title, state: i.state, alerts: i.alert_count, suggested: i.suggested_count || undefined,
        top_severity: i.top_severity || undefined, first_at: i.first_at ?? undefined, last_at: i.last_at ?? undefined,
      })),
      ...(error ? failureFields('incidents', error) : {}),
    },
  } : null, [data, cluster, error, shown.length])

  const refresh = () => void queryClient.invalidateQueries({ queryKey: ['alert-inbox'] })

  return (
    <div className="card flex-1 min-h-0 flex flex-col overflow-auto" data-testid="alert-incidents">
      <div className="flex items-center justify-between gap-3 px-4 py-3 text-sm text-slate-300">
        <span>{tr('alertIncidents.subtitle', 'Alerts that belong to one problem, grouped by the same Alertmanager group, or suggested when they start close together on the same workload.')}</span>
        <label className="flex items-center gap-2 whitespace-nowrap">
          <input type="checkbox" checked={showClosed} onChange={(e) => setShowClosed(e.target.checked)} data-testid="incident-show-closed" />
          {tr('alertIncidents.showClosed', 'Show closed')}
        </label>
      </div>
      {error && shown.length > 0 && <RefreshFailure failure={failureOf(error, errorUpdatedAt)} className="px-4" />}
      <table className="w-full text-sm table-fixed">
        <thead className="text-slate-400">
          <tr>
            <th className="text-left py-3 px-4">{tr('alertIncidents.col.incident', 'Incident')}</th>
            <th className="text-right py-3 px-4 w-[90px]">{tr('alertIncidents.col.alerts', 'Alerts')}</th>
            <th className="text-left py-3 px-4 w-[110px]">{tr('alertIncidents.col.severity', 'Severity')}</th>
            <th className="text-left py-3 px-4 w-[100px]">{tr('alertIncidents.col.first', 'First')}</th>
            <th className="text-left py-3 px-4 w-[100px]">{tr('alertIncidents.col.last', 'Last')}</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-700">
          {shown.map((i) => (
            <IncidentRow key={i.id} item={i} open={openId === i.id} onToggle={() => setOpenId(openId === i.id ? null : i.id)}
              siblings={items} onOpenAlert={onOpenAlert} onChanged={refresh} tr={tr} />
          ))}
          {isLoading && (
            <tr><td colSpan={5} className="py-10 px-4 text-center text-slate-400"><span className="inline-flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" />{tr('common.loading', 'Loading…')}</span></td></tr>
          )}
          {!isLoading && shown.length === 0 && (
            <tr><td colSpan={5} className="py-10 px-4 text-center text-slate-400" data-testid={error ? 'incident-read-error' : 'incident-empty'}>
              {error ? failureText(error) : tr('alertIncidents.empty', 'No incidents: no alerts have been grouped.')}
            </td></tr>
          )}
        </tbody>
      </table>
    </div>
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
      <tr className="text-slate-200 hover:bg-slate-800/60 cursor-pointer" {...openOnPress(onToggle)} data-testid={`incident-row-${item.id}`}>
        <td className="py-3 px-4">
          <span className="block truncate font-medium text-ink" title={item.title}>{item.title || '-'}</span>
          {item.state === 'resolved' && <span className="text-xs text-slate-400">{tr('alertIncidents.closed', 'Closed')}</span>}
          {item.suggested_count > 0 && (
            <span className="ml-2 rounded-full border border-amber-800/60 bg-amber-900/30 px-1.5 py-0.5 text-xs text-amber-300" data-testid="incident-suggested-chip">
              {tr('alertIncidents.suggestedChip', '{{count}} suggested', { count: item.suggested_count })}
            </span>
          )}
        </td>
        <td className="py-3 px-4 text-right">{item.alert_count}</td>
        <td className={`py-3 px-4 text-xs ${severityClass[item.top_severity] ?? 'text-slate-400'}`}>{item.top_severity || '-'}</td>
        <td className="py-3 px-4 text-xs whitespace-nowrap" title={item.first_at ? utcTitle(item.first_at) : undefined}>{item.first_at ? formatAge(item.first_at) : '-'}</td>
        <td className="py-3 px-4 text-xs whitespace-nowrap" title={item.last_at ? utcTitle(item.last_at) : undefined}>{item.last_at ? formatAge(item.last_at) : '-'}</td>
      </tr>
      {open && (
        <tr>
          <td colSpan={5} className="bg-slate-900/40 px-4 py-3">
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
  if (!data) return <span className="text-slate-400">{error ? failureText(error) : tr('common.loading', 'Loading…')}</span>
  const view = investigateIncidentView(data.investigate_now, tr)
  const targets = mergeTargets(siblings, id)
  const busy = member.isPending || close.isPending || merge.isPending || investigate.isPending
  const alertLine = (a: AlertInboxItem, actions: React.ReactNode) => (
    <li key={a.id} className="flex items-center gap-3 py-1" data-testid={`incident-alert-${a.id}`}>
      <button type="button" onClick={() => onOpenAlert(a.id)} className="min-w-0 flex-1 truncate text-left text-primary-300 hover:underline" title={a.alertname}>
        {a.alertname || '-'}{a.namespace ? ` · ${a.namespace}` : ''}
      </button>
      <span className={`text-xs ${severityClass[a.severity] ?? 'text-slate-400'}`}>{a.severity || '-'}</span>
      <span className="text-xs text-slate-400">{tr(`alertInbox.status.${a.status}`, a.status)}</span>
      {actions}
    </li>
  )
  return (
    <div className="space-y-3 text-sm" data-testid="incident-detail">
      <ul className="divide-y divide-slate-700/60">
        {data.alerts.map((a) => alertLine(a, data.state === 'open' && (
          <button type="button" className="btn-row" disabled={busy} data-testid="incident-remove"
            onClick={() => member.mutate({ alertId: a.id, op: 'remove' })}>{tr('alertIncidents.remove', 'Take out')}</button>
        )))}
      </ul>
      {data.suggested.length > 0 && (
        <div>
          <p className="mb-1 text-xs text-amber-300">{tr('alertIncidents.suggestedHead', 'Suggested: started close to these, on the same workload. Not part of the incident until accepted.')}</p>
          <ul className="divide-y divide-slate-700/60">
            {data.suggested.map((a) => alertLine(a, (
              <>
                <button type="button" className="btn-row" disabled={busy} data-testid="incident-accept" onClick={() => member.mutate({ alertId: a.id, op: 'accept' })}>{tr('alertIncidents.accept', 'Add')}</button>
                <button type="button" className="btn-row" disabled={busy} data-testid="incident-reject" onClick={() => member.mutate({ alertId: a.id, op: 'reject' })}>{tr('alertIncidents.reject', 'Not related')}</button>
              </>
            )))}
          </ul>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {view.show && (
          <button type="button" className="btn-row inline-flex items-center gap-1" disabled={!view.enabled || busy} data-testid="incident-investigate"
            onClick={() => investigate.mutate(false)}>
            {investigate.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Bot className="w-4 h-4" />}
            {tr('alertIncidents.investigate', 'Investigate incident')}
          </button>
        )}
        {canInvestigateAgain(data.investigate_now, data.investigation?.status) && (
          <button type="button" className="btn-row inline-flex items-center gap-1" disabled={busy} data-testid="incident-investigate-again"
            onClick={() => investigate.mutate(true)}>
            {investigate.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Bot className="w-4 h-4" />}
            {tr('alertIncidents.investigateAgain', 'Investigate again')}
          </button>
        )}
        {view.show && view.note &&<span className="text-xs text-slate-400">{view.note}</span>}
        {data.investigation && (
          <span className="text-xs text-slate-300" data-testid="incident-investigation-status">
            {tr('alertIncidents.investigation', 'Investigation: {{status}}', { status: tr(`investigations.status.${data.investigation.status}`, data.investigation.status) })}
          </span>
        )}
        <button type="button" className="btn-row ml-auto" disabled={busy} data-testid="incident-close" onClick={() => close.mutate(data.state !== 'open')}>
          {data.state === 'open' ? tr('alertIncidents.close', 'Close incident') : tr('alertIncidents.reopen', 'Reopen')}
        </button>
        {data.state === 'open' && targets.length > 0 && (
          <>
            <select value={mergeInto} onChange={(e) => setMergeInto(e.target.value)} className="h-8 rounded-lg border border-control bg-slate-900 px-2 text-xs text-ink" data-testid="incident-merge-select"
              aria-label={tr('alertIncidents.mergeInto', 'Merge into')}>
              <option value="">{tr('alertIncidents.mergeInto', 'Merge into')}</option>
              {targets.map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}
            </select>
            <button type="button" className="btn-row" disabled={busy || !mergeInto} data-testid="incident-merge" onClick={() => merge.mutate(mergeInto)}>{tr('alertIncidents.merge', 'Merge')}</button>
          </>
        )}
      </div>
      {problem && <p className="text-xs text-red-300" data-testid="incident-problem">{problem}</p>}
    </div>
  )
}
