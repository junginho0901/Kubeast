import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'
import { LinkButton } from '@/components/ui/LinkButton'
import { Table } from '@/components/ui/Table'
import { TextField } from '@/components/ui/TextField'
import { ActionButton } from '@/components/ui/ActionButton'
import { X } from '@/components/ui/icons'
import { useLocation } from 'react-router-dom'

import Select from '@/components/ui/Select'
import { usePermission } from '@/hooks/usePermission'
import { formatTime } from '../zoneTime'
import { traceApi } from '../api'
import { dashboardQueries } from '../queries'
import { withTrace } from '../traces/traceParam'
import { errorText } from '../variableState'
import {
  deleteFunnel, emptyStep, FUNNEL_SAVED_MAX, FUNNEL_SPSS, FUNNEL_STEPS_MAX, FUNNEL_STEPS_MIN, FUNNEL_TRACES, funnelOf, funnelQuery, savedFunnels, saveFunnel, stepProblem, type FunnelStep,
} from './funnel'
import { personStorage } from '@/services/personStorage'

interface Props {
  cluster: string
  fromMs: number
  toMs: number
  namespace?: string
  // the trace store of its registered name; none = the default
  source?: string
}

const ms = (v: number | null): string => (v === null ? '—' : `${Math.round(v)} ms`)

/** Closed it reads nothing; a press of Run makes one trace search. */
export default function TraceFunnel({ cluster, fromMs, toMs, namespace, source }: Props) {
  const { t } = useTranslation()
  const { search } = useLocation()
  const [open, setOpen] = useState(false)
  const [steps, setSteps] = useState<FunnelStep[]>(() => [emptyStep(), emptyStep()])
  const [ran, setRan] = useState<{ steps: FunnelStep[]; run: number; fromMs: number; toMs: number; source?: string } | null>(null)
  const [name, setName] = useState('')
  const [saved, setSaved] = useState(() => savedFunnels(personStorage, cluster))
  const [saveFailed, setSaveFailed] = useState(false)
  const problem = stepProblem(steps)
  const read = useQuery({
    // the key holds what the answer depends on; `run` alone counts from 1 again on a reopened screen
    queryKey: ['dashboards', 'funnel', cluster, ran?.source ?? '', namespace ?? '', ran && funnelQuery(ran.steps), ran?.fromMs, ran?.toMs, ran?.run],
    queryFn: ({ signal }) => dashboardQueries.run(() => traceApi.search(cluster, funnelQuery(ran!.steps),{ start: new Date(ran!.fromMs).toISOString(), end: new Date(ran!.toMs).toISOString(), limit: FUNNEL_TRACES, spss: FUNNEL_SPSS }, signal, undefined, namespace, undefined, ran!.source)),
    enabled: !!ran,
    retry: false,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  })
  const limit = read.data?.limit ?? FUNNEL_TRACES
  const funnel = ran && read.data ? funnelOf(ran.steps, read.data.traces ?? [], limit) : null
  // a namespace filter or grant keeps the other namespaces' spans out of the search (the server adds it to every spanset)
  const { namespacesOn } = usePermission()
  // of a grant's namespaces the server searches those whose pod logs may be read, and its answer names them
  const limited = namespace ? [namespace] : (read.data?.namespaces ?? namespacesOn(cluster) ?? [])
  const unseen = (i: number) => limited.length > 0 && funnel?.rows[i]?.traces === 0
  const set = (i: number, key: keyof FunnelStep, value: string) => setSteps((s) => s.map((step, j) => (j === i ? { ...step, [key]: value } : step)))
  const save = () => {
    const ok = saveFunnel(personStorage, cluster, name, steps)
    setSaveFailed(!ok)
    if (ok) setSaved(savedFunnels(personStorage, cluster))
  }
  const named = saved.find((f) => f.name === name)
  const columns: { key: keyof FunnelStep; label: string }[] = [
    { key: 'service', label: t('dashboards.funnel.service') },
    { key: 'name', label: t('dashboards.funnel.name') },
    { key: 'filter', label: t('dashboards.funnel.filter') },
  ]
  return (
    <div className="flex flex-col gap-2" data-testid="trace-funnel">
      <ActionButton size="xsmall" className="self-start" aria-expanded={open} data-on={open} onClick={() => setOpen((v) => !v)} data-testid="trace-funnel-toggle">{t('dashboards.funnel.title')}</ActionButton>
      {open && (
        <>
          <form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); if (!problem) setRan({ steps, run: (ran?.run ?? 0) + 1, fromMs, toMs, source }) }}>
            <ol className="flex list-none flex-col gap-2">
              {steps.map((step, i) => (
                <li key={i} className="flex flex-wrap items-end gap-2" data-testid="trace-funnel-step">
                  <span className="w-6 pb-2 text-right text-xs text-fg-neutral-muted">{i + 1}</span>
                  {columns.map((c) => (
                    <label key={c.key} className="flex min-w-40 flex-1 flex-col gap-1 text-xs font-semibold text-fg-neutral">
                      {c.label}
                      <TextField size="xsmall" className="w-full min-w-0" maxLength={200} value={step[c.key]} onChange={(e) => set(i, c.key, e.target.value)} data-testid={`trace-funnel-${c.key}`} />
                    </label>
                  ))}
                  <ActionButton size="xsmall" variant="criticalWeak" disabled={steps.length <= FUNNEL_STEPS_MIN} onClick={() => setSteps((s) => s.filter((_, j) => j !== i))} aria-label={t('dashboards.funnel.remove', { step: i + 1 })} data-testid="trace-funnel-remove"><X aria-hidden className="h-3.5 w-3.5" /></ActionButton>
                </li>
              ))}
            </ol>
            <div className="flex flex-wrap items-center gap-2">
              <ActionButton size="xsmall" disabled={steps.length >= FUNNEL_STEPS_MAX} onClick={() => setSteps((s) => [...s, emptyStep()])} data-testid="trace-funnel-add">{t('dashboards.funnel.add')}</ActionButton>
              <ActionButton type="submit" variant="brandSolid" size="xsmall" loading={read.isFetching && ran?.steps === steps && ran.fromMs === fromMs && ran.toMs === toMs} disabled={!!problem} data-testid="trace-funnel-run">{t('dashboards.funnel.run')}</ActionButton>
              {problem && problem !== 'incomplete' && <span className="text-xs text-fg-warning-contrast" data-testid="trace-funnel-problem">{t(`dashboards.funnel.problem.${problem}`)}</span>}
            </div>
          </form>
          <div className="flex flex-wrap items-center gap-2">
            {saved.length > 0 && (
              <Select
                size="xsmall"
                className="w-56"
                value={named?.name ?? ''}
                onChange={(v) => { const f = saved.find((x) => x.name === v); if (f) { setName(f.name); setSteps(f.steps) } }}
                options={[{ value: '', label: t('dashboards.funnel.saved') }, ...saved.map((f) => ({ value: f.name, label: f.name }))]}
                ariaLabel={t('dashboards.funnel.saved')}
                testId="trace-funnel-saved"
              />
            )}
            <div className="flex items-center gap-2">
              <TextField size="xsmall" className="w-48! min-w-0" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} placeholder={t('dashboards.funnel.saveName')} aria-label={t('dashboards.funnel.saveName')} data-testid="trace-funnel-save-name" />
              <ActionButton size="xsmall" disabled={!name.trim()} onClick={save} data-testid="trace-funnel-save">{t('dashboards.funnel.save')}</ActionButton>
            </div>
            {named && <ActionButton size="xsmall" variant="criticalWeak" onClick={() => { deleteFunnel(personStorage, cluster, named.name); setSaved(savedFunnels(personStorage, cluster)); setName('') }} data-testid="trace-funnel-delete">{t('dashboards.funnel.delete')}</ActionButton>}
            {saveFailed && <span role="alert" className="text-xs text-fg-critical" data-testid="trace-funnel-save-failed">{saved.length >= FUNNEL_SAVED_MAX && !named ? t('dashboards.funnel.saveFull', { max: FUNNEL_SAVED_MAX }) : t('dashboards.funnel.saveFailed')}</span>}
          </div>
          {read.isFetching && <p className="text-sm text-fg-neutral-muted" role="status">{t('dashboards.funnel.reading')}</p>}
          {read.isError && <p role="alert" className="text-sm text-fg-critical" data-testid="trace-funnel-failed">{t('dashboards.funnel.failed', { reason: errorText(read.error) })}</p>}
          {funnel && ran && (
            <div className="flex flex-col gap-1" data-testid="trace-funnel-result">
              <p className="text-xs text-fg-neutral-muted" data-testid="trace-funnel-basis">{t('dashboards.funnel.basis', { sample: funnel.sample, limit })}{` ${t('dashboards.funnel.range', { from: formatTime(ran.fromMs), to: formatTime(ran.toMs) })}`}{funnel.atLimit ? ` ${t('dashboards.funnel.atLimit')}` : ''}{funnel.clipped > 0 ? ` ${t('dashboards.funnel.clipped', { traces: funnel.clipped, spss: FUNNEL_SPSS })}` : ''}</p>
              {limited.length > 0 && <p className="text-xs text-fg-warning-contrast" data-testid="trace-funnel-limited">{t('dashboards.funnel.limited', { namespaces: limited.join(', ') })}</p>}
              <Table className="text-left">
                <thead className="text-xs text-fg-neutral-muted">
                  <tr>
                    <th scope="col" className="py-1 pr-3">{t('dashboards.funnel.colStep')}</th>
                    <th scope="col" className="py-1 pr-3 text-right">{t('dashboards.funnel.colTraces')}</th>
                    <th scope="col" className="py-1 pr-3 text-right">{t('dashboards.funnel.colShare')}</th>
                    <th scope="col" className="py-1 pr-3 text-right">{t('dashboards.funnel.colMedian')}</th>
                    <th scope="col" className="py-1 pr-3 text-right">p90</th>
                    <th scope="col" className="py-1">{t(limited.length > 0 ? 'dashboards.funnel.colNotSeen' : 'dashboards.funnel.colDropped')}</th>
                  </tr>
                </thead>
                <tbody>
                  {funnel.rows.map((r, i) => (
                    <tr key={i} className="border-t border-stroke-neutral-subtle" data-testid="trace-funnel-row">
                      <td className="py-1 pr-3 [overflow-wrap:anywhere]">{`${i + 1}. ${ran.steps[i].service} ${ran.steps[i].name}`}</td>
                      <td className="py-1 pr-3 text-right tabular-nums">{unseen(i) ? t('dashboards.funnel.unseen') : r.traces}</td>
                      <td className="py-1 pr-3 text-right tabular-nums">{!unseen(i) && i > 0 && funnel.rows[i - 1].traces > 0 ?`${Math.round((r.traces / funnel.rows[i - 1].traces) * 100)}%` : '—'}</td>
                      <td className="py-1 pr-3 text-right tabular-nums">{ms(r.medianMs)}</td>
                      <td className="py-1 pr-3 text-right tabular-nums">{ms(r.p90Ms)}</td>
                      <td className="py-1">
                        {(unseen(i + 1) ? [] : r.dropped).map((id) => <LinkButton key={id} to={{ search: withTrace(search, id, cluster, ran.source) }} size="xs" className="mr-2 font-mono" data-testid="trace-funnel-example">{id.slice(0, 8)}</LinkButton>)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </div>
          )}
        </>
      )}
    </div>
  )
}
