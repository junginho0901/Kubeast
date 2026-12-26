import { useState } from 'react'
import { ActionButton } from '@/components/ui/ActionButton'
import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'

import { client } from '@/services/api/client'
import { filterText, type AdhocFilter } from './adhoc'
import { queryApi } from './api'
import { diagnose, type Target, type Verdict } from './diagnose'
import { dashboardQueries } from './queries'
import { firstSelector, whyFilters, type FilterWhy } from './whyFilters'
import { errorText } from './variableState'
import { failedNotice, useScreenNotice } from './screenNotices'

interface TargetsAnswer {
  available?: boolean
  targets?: Target[]
}

/** The cluster's scrape targets: one read per cluster a minute, made only once the person asked (enabled). */
function useTargets(cluster: string, enabled: boolean) {
  return useQuery({
    queryKey: ['dashboards', 'targets', cluster],
    queryFn: async ({ signal }) => {
      const { data } = await client.get<TargetsAnswer>('/cluster/prometheus/targets', { params: { cluster }, signal, listStatus: false })
      return data
    },
    enabled,
    staleTime: 60_000,
    gcTime: 120_000,
    retry: false,
    refetchOnWindowFocus: false,
  })
}

export interface WhyProps {
  cluster: string
  exprs: string[]
  // the viewer's ad hoc filters in effect on this panel (written into `exprs`), the source its reads go to, and the range its label reads look back over
  filters?: AdhocFilter[]
  source?: string
  since?: string
}

/**
 * The button under "No data": why the panel may be empty, from the scrape targets of the jobs its queries name (up = 0 and
 * the last scrape's error). Nothing is read until it is pressed; the answer is fixed sentences, no model.
 */
export default function WhyEmpty({ cluster, exprs, filters = [], source, since }: WhyProps) {
  const { t } = useTranslation()
  const [asked, setAsked] = useState(false)
  // with filters in effect the button looks at them first; the scrape targets are read only when they are not the reason
  const selector = filters.length > 0 ? firstSelector(exprs[0] ?? '', filters) : null
  const filtered = useFilterVerdict(cluster, selector, filters, source, since, asked && selector !== null)
  const filterDone = selector === null || filtered.data?.kind === 'none'
  const read = useTargets(cluster, asked && filterDone)
  const verdict: Verdict | null = read.data?.available === false ? { kind: 'noTargets' } : read.data ? diagnose(read.data.targets ?? [], exprs) : null
  const found = filtered.data && filtered.data.kind !== 'none' ? filtered.data : null
  // the chat is told the verdict as the panel says it: its name, the jobs and counts, never a target's address or error
  useScreenNotice(`why-empty:${cluster}`, !asked ? null : read.isError ? failedNotice(read.error) : !found && verdict ? verdictNotice(verdict) : null)
  // the chat is told the verdict's name and the filter's key, never a value
  useScreenNotice(`why-filters:${cluster}`, !asked ? null : filtered.isError ? failedNotice(filtered.error) : filtered.data && filtered.data.kind !== 'none' ? { why: filtered.data.kind, ...('key' in filtered.data ? { filter_key: filtered.data.key } : {}) } : null)
  return (
    <div className="flex flex-col items-center gap-1 text-xs text-fg-neutral-muted" data-testid="why-empty">
      {!asked && <ActionButton size="xsmall" onClick={() => setAsked(true)} data-testid="why-empty-ask">{t('dashboards.why.ask')}</ActionButton>}
      {asked && selector !== null && filtered.isPending && <p data-testid="why-empty-filters-reading">{t('dashboards.why.askFilters')}</p>}
      {asked && filtered.isError && <p data-testid="why-empty-filters-failed">{t('dashboards.why.filtersReadFailed', { reason: errorText(filtered.error) })}</p>}
      {found && <FilterSaid why={found} />}
      {asked && !found && filterDone && read.isPending && <p>{t('dashboards.why.reading')}</p>}
      {asked && !found && read.isError && <p data-testid="why-empty-failed">{t('dashboards.why.failed', { reason: errorText(read.error) })}</p>}
      {!found && verdict && <Said verdict={verdict} />}
    </div>
  )
}

function verdictNotice(v: Verdict): Record<string, unknown> {
  switch (v.kind) {
    case 'noTargets': return { why: v.kind }
    case 'jobMissing':
    case 'allUp': return { why: v.kind, jobs: v.jobs }
    case 'down': return { why: v.kind, down: v.targets.length + v.more, jobs: [...new Set(v.targets.map((t) => t.job))], ...(v.short ? { short_window: { window: v.short.window, scrape_interval: v.short.interval, jobs: v.short.jobs } } : {}) }
    case 'shortWindow': return { why: v.kind, window: v.window, scrape_interval: v.interval, jobs: v.jobs }
  }
}

/** The reads of the filter check: one per label key, each through the dashboard's query door, cut when the panel goes or the button is read again after a minute. */
function useFilterVerdict(cluster: string, selector: string | null, filters: AdhocFilter[], source: string | undefined, since: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ['dashboards', 'why-filters', cluster, source ?? '', since ?? '', selector, JSON.stringify(filters.map((f) => [f.key, f.operator, f.value, f.values ?? null]))],
    queryFn: ({ signal }) => whyFilters(selector as string, filters, (label, sel) => dashboardQueries.run(() => queryApi.labels(cluster, { label, selector: sel, since, source }, signal))),
    enabled,
    staleTime: 60_000,
    gcTime: 120_000,
    retry: false,
    refetchOnWindowFocus: false,
  })
}

function FilterSaid({ why }: { why: Exclude<FilterWhy, { kind: 'none' }> }) {
  const { t } = useTranslation()
  switch (why.kind) {
    case 'labelMissing': return <p data-testid="why-empty-label-missing">{t('dashboards.why.labelMissing', { key: why.key })}</p>
    case 'noMatch': return <p className="[overflow-wrap:anywhere]" data-testid="why-empty-no-match">{t('dashboards.why.noMatch', { filter: filterText(why.filter, { oneOf: t('dashboards.variables.oneOf'), noneOf: t('dashboards.variables.noneOf') }), key: why.key, values: why.values.join(', ') })}</p>
    case 'together': return <p data-testid="why-empty-together">{t('dashboards.why.together')}</p>
  }
}

function Said({ verdict }: { verdict: Verdict }) {
  const { t } = useTranslation()
  switch (verdict.kind) {
    case 'noTargets': return <p data-testid="why-empty-none">{t('dashboards.why.noTargets')}</p>
    case 'jobMissing': return <p data-testid="why-empty-missing">{t('dashboards.why.jobMissing', { jobs: verdict.jobs.join(', ') })}</p>
    case 'shortWindow': return <p data-testid="why-empty-window">{t('dashboards.why.shortWindow', { window: verdict.window, interval: verdict.interval, jobs: verdict.jobs.join(', ') })}</p>
    case 'allUp': return <p data-testid="why-empty-up">{t('dashboards.why.allUp', { jobs: verdict.jobs.join(', ') })}</p>
    case 'down':
      return (
        <div data-testid="why-empty-down">
          <p>{t('dashboards.why.down')}</p>
          <ul className="font-mono [overflow-wrap:anywhere]">
            {verdict.targets.map((x) => <li key={`${x.job}-${x.instance}`}>{t('dashboards.why.target', { job: x.job, instance: x.instance, error: x.last_error || t('dashboards.why.noError') })}</li>)}
          </ul>
          {verdict.more > 0 && <p>{t('dashboards.why.more', { count: verdict.more })}</p>}
          {verdict.short && <p data-testid="why-empty-window">{t('dashboards.why.shortWindowToo', { window: verdict.short.window, interval: verdict.short.interval, jobs: verdict.short.jobs.join(', ') })}</p>}
        </div>
      )
  }
}
