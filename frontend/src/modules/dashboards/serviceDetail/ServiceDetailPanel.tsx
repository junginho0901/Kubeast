import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'
import { Link, useLocation } from 'react-router-dom'
import { X } from 'lucide-react'

import CustomDropdown from '@/components/CustomDropdown'
import { ModalOverlay } from '@/components/ModalOverlay'
import { useObsSources } from '@/hooks/useObsSources'
import { usePermission } from '@/hooks/usePermission'
import { formatTime } from '../zoneTime'
import '../strings'
import { queryApi, traceApi, type InstantAnswer } from '../api'
import { dashboardQueries } from '../queries'
import { useTraceStore } from '../useTraceStore'
import { withTrace } from '../traces/traceParam'
import { errorText } from '../variableState'
import {
  databaseQuery, endpointQuery, operations, rangeSeconds, SEARCH_LIMIT, SEARCH_SPSS, servicesQuery, slowSpanQuery, slowSpans, slowThresholdMs, type Operation,
} from './serviceDetail'

interface Props {
  cluster: string
  fromMs: number
  toMs: number
  /** the dashboard's range resolved at this moment, for Refresh (fromMs and toMs move only with its refresh) */
  rangeNow: () => { fromMs: number; toMs: number } | null
  onClose: () => void
}

const READ = { retry: false, staleTime: 60_000, refetchOnWindowFocus: false } as const

/**
 * A panel at the right of the service overview. Open, it reads the service names; a chosen service adds two instant
 * queries (endpoints, database calls) and one trace search (slow spans). The range is the one of the moment it was
 * opened: the dashboard's refresh moves the range under it, and nothing is read again until Refresh is pressed.
 */
export default function ServiceDetailPanel({ cluster, fromMs: nowFrom, toMs: nowTo, rangeNow, onClose }: Props) {
  const { t } = useTranslation()
  const traceStore = useTraceStore(cluster)
  const traces = useObsSources(cluster, { metrics: false }).traces.state
  const { namespacesOn } = usePermission()
  const [service, setService] = useState('')
  const [{ fromMs, toMs, press }, setRange] = useState({ fromMs: nowFrom, toMs: nowTo, press: 0 })
  const seconds = rangeSeconds(fromMs, toMs)
  const at = Math.floor(toMs / 1000)
  const instant = (kind: string, query: string, enabled: boolean) => ({
    queryKey: ['dashboards', 'service-detail', kind, cluster, at, query, press],
    queryFn: ({ signal }: { signal: AbortSignal }) => dashboardQueries.run(() => queryApi.instant(cluster, query, at, signal)),
    enabled,
    ...READ,
  })
  const names = useQuery<InstantAnswer>(instant('names', servicesQuery(seconds), true))
  const endpoints = useQuery<InstantAnswer>(instant('endpoints', endpointQuery(service, seconds), service !== ''))
  const database = useQuery<InstantAnswer>(instant('database', databaseQuery(service, seconds), service !== ''))
  const threshold = slowThresholdMs(operations(endpoints.data?.results ?? []))
  const noSearch = (traceStore !== null && traceStore !== 'tempo') || traces === 'off'
  const spans = useQuery({
    queryKey: ['dashboards', 'service-detail', 'spans', cluster, fromMs, toMs, service, threshold, press],
    queryFn: ({ signal }) => dashboardQueries.run(() => traceApi.search(cluster, slowSpanQuery(service, threshold), { start: new Date(fromMs).toISOString(), end: new Date(toMs).toISOString(), limit: SEARCH_LIMIT, spss: SEARCH_SPSS }, signal)),
    // after the endpoints, whose p95 gives the duration to look above
    enabled: service !== '' && traceStore === 'tempo' && traces === 'on' && (endpoints.isSuccess || endpoints.isError),
    ...READ,
  })
  const list = (names.data?.results ?? []).map((r) => r.metric?.service_name ?? '').filter(Boolean).sort()
  const noMetrics = names.isSuccess && (!names.data.available || list.length === 0)
  const limited = (namespacesOn(cluster) ?? []).length > 0
  return (
    <ModalOverlay onClose={onClose}>
      <div role="dialog" aria-modal="true" aria-label={t('dashboards.serviceDetail.title')} className="fixed inset-y-0 right-0 flex w-full max-w-lg flex-col border-l border-hairline bg-slate-900 shadow-2xl" data-testid="service-detail" onClick={(e) => e.stopPropagation()}>
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-hairline px-4 py-3">
          <h2 className="text-lg font-semibold text-ink">{t('dashboards.serviceDetail.title')}</h2>
          <button type="button" className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-700 hover:text-ink focus-visible:outline-2 focus-visible:outline-primary-400" onClick={onClose} aria-label={t('common.close', { defaultValue: 'Close' })} data-testid="service-detail-close">
            <X aria-hidden className="h-5 w-5" />
          </button>
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
            <span data-testid="service-detail-range">{t('dashboards.serviceDetail.range', { from: formatTime(fromMs), to: formatTime(toMs) })}</span>
            <button type="button" className="btn-row" onClick={() => { const next = rangeNow(); setRange((r) => ({ fromMs: next?.fromMs ?? nowFrom, toMs: next?.toMs ?? nowTo, press: r.press + 1 })) }} data-testid="service-detail-refresh">{t('dashboards.serviceDetail.refresh')}</button>
          </div>
          {names.isLoading && <p className="text-slate-400" role="status">{t('dashboards.serviceDetail.reading')}</p>}
          {names.isError && <p role="alert" className="text-notice-text-failed" data-testid="service-detail-failed">{t('dashboards.serviceDetail.failed', { reason: errorText(names.error) })}</p>}
          {noMetrics && <p className="text-slate-400" data-testid="service-detail-no-metrics">{t(limited ? 'dashboards.serviceDetail.noMetricsLimited' : 'dashboards.serviceDetail.noMetrics')}</p>}
          {list.length > 0 && (
            <CustomDropdown
              size="sm"
              className="w-full"
              value={service}
              onChange={setService}
              options={[{ value: '', label: t('dashboards.serviceDetail.choose') }, ...list.map((s) => ({ value: s, label: s }))]}
              ariaLabel={t('dashboards.serviceDetail.service')}
              testId="service-detail-service"
            />
          )}
          {!!names.data?.more && <p className="text-xs text-slate-400">{t('dashboards.serviceDetail.namesCut', { count: list.length })}</p>}
          {service !== '' && (
            <>
              <Operations title={t('dashboards.serviceDetail.endpoints')} empty={t('dashboards.serviceDetail.noEndpoints')} read={endpoints} testId="service-detail-endpoints" />
              <Operations title={t('dashboards.serviceDetail.database')} empty={t('dashboards.serviceDetail.noDatabase')} read={database} testId="service-detail-database" />
              <Section title={t('dashboards.serviceDetail.spans')} testId="service-detail-spans">
                {noSearch ? <p className="text-slate-400" data-testid="service-detail-no-search">{t('dashboards.serviceDetail.noSearch')}</p>
                  : spans.isError ? <p role="alert" className="text-notice-text-failed">{t('dashboards.serviceDetail.failed', { reason: errorText(spans.error) })}</p>
                  : !spans.data ? <p className="text-slate-400" role="status">{t('dashboards.serviceDetail.reading')}</p>
                  : <SlowSpans found={spans.data.traces ?? []} limit={spans.data.limit ?? SEARCH_LIMIT} threshold={threshold} cluster={cluster} />}
              </Section>
            </>
          )}
        </div>
      </div>
    </ModalOverlay>
  )
}

function Section({ title, testId, children }: { title: string; testId: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1" data-testid={testId}>
      <h3 className="font-semibold text-ink">{title}</h3>
      {children}
    </section>
  )
}

function Operations({ title, empty, read, testId }: { title: string; empty: string; read: { data?: InstantAnswer; error: unknown; isError: boolean }; testId: string }) {
  const { t } = useTranslation()
  const rows: Operation[] = operations(read.data?.results ?? [])
  return (
    <Section title={title} testId={testId}>
      {read.isError ? <p role="alert" className="text-notice-text-failed">{t('dashboards.serviceDetail.failed', { reason: errorText(read.error) })}</p>
        : !read.data ? <p className="text-slate-400" role="status">{t('dashboards.serviceDetail.reading')}</p>
        : rows.length === 0 ? <p className="text-slate-400" data-testid={`${testId}-empty`}>{empty}</p>
        : (
          <table className="w-full text-left">
            <thead className="text-xs text-slate-400">
              <tr>
                <th scope="col" className="py-1 pr-3">{t('dashboards.serviceDetail.colName')}</th>
                <th scope="col" className="py-1 text-right">{t('dashboards.serviceDetail.colP95')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.name} className="border-t border-slate-700" data-testid={`${testId}-row`}>
                  <td className="py-1 pr-3 [overflow-wrap:anywhere]">{r.name}</td>
                  <td className="py-1 text-right tabular-nums">{Math.round(r.p95Ms)} ms</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
    </Section>
  )
}

function SlowSpans({ found, limit, threshold, cluster }: { found: Parameters<typeof slowSpans>[0]; limit: number; threshold: number; cluster: string }) {
  const { t } = useTranslation()
  const { search } = useLocation()
  const rows = slowSpans(found)
  return (
    <>
      <p className="text-xs text-slate-400" data-testid="service-detail-spans-basis">{t(threshold > 0 ? 'dashboards.serviceDetail.spansBasis' : 'dashboards.serviceDetail.spansBasisAll', { traces: found.length, limit, spss: SEARCH_SPSS, ms: threshold })}</p>
      {rows.length === 0 ? <p className="text-slate-400" data-testid="service-detail-spans-empty">{t('dashboards.serviceDetail.noSpans')}</p> : (
        <ul className="flex flex-col">
          {rows.map((r) => (
            <li key={`${r.traceId}${r.spanId}`} className="flex justify-between gap-3 border-t border-slate-700 py-1" data-testid="service-detail-span">
              <Link to={{ search: withTrace(search, r.traceId, cluster) }} className="min-w-0 text-primary-400 [overflow-wrap:anywhere] hover:underline focus-visible:outline-2 focus-visible:outline-primary-400">{r.name || r.traceId.slice(0, 16)}</Link>
              <span className="shrink-0 tabular-nums">{Math.round(r.durationMs)} ms</span>
            </li>
          ))}
        </ul>
      )}
    </>
  )
}
