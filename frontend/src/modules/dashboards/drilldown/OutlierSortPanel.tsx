import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'

import { ActionButton } from '@/components/ui/ActionButton'
import { LinkButton } from '@/components/ui/LinkButton'
import { Table } from '@/components/ui/Table'
import { useObsSources } from '@/hooks/useObsSources'
import { cardinalityOffered } from '@/utils/obsSources'
import { queryApi } from '../api'
import { dashboardQueries } from '../queries'
import { useTsdb } from '../useTsdb'
import { errorText } from '../variableState'
import { OUTLIER_SERIES, outlierNames, outlierQuery, rankByOutlier } from './outlierSort'

/** On press: the TSDB status read "Why heavy" makes (shared with it, kept five minutes) and one instant query. */
export default function OutlierSort({ cluster, atMs, onPick }: { cluster: string; atMs: number; onPick: (metric: string) => void }) {
  const { t } = useTranslation()
  const [asked, setAsked] = useState(false)
  const offered = cardinalityOffered(useObsSources(cluster))
  const tsdb = useTsdb(cluster, asked && offered)
  const names = outlierNames((tsdb.data?.status?.series_by_metric ?? []).map((m) => m.name))
  const at = Math.floor(atMs / 1000)
  const read = useQuery({
    queryKey: ['dashboards', 'drilldown', 'outliers', cluster, at, names.join()],
    queryFn: ({ signal }) => dashboardQueries.run(() => queryApi.instant(cluster, outlierQuery(names), at, signal)),
    enabled: asked && offered && names.length > 0,
    retry: false,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  })
  // no store of its own to name the heaviest metrics, or a grant limited to namespaces: no button (as "Why heavy")
  if (!offered) return null
  const failed = tsdb.error ?? read.error
  const rows = read.data?.available ? rankByOutlier(names, read.data.results ?? []) : null
  const none = tsdb.data && (tsdb.data.available === false || tsdb.data.shared || names.length === 0)
  return (
    <div className="flex flex-col gap-2" data-testid="drilldown-outliers">
      {/* the button stays after the press, so the keyboard focus is not dropped to the page */}
      <ActionButton size="xsmall" className={`self-start ${asked ? 'opacity-60' : ''}`} aria-disabled={asked} onClick={() => setAsked(true)} data-testid="drilldown-outliers-ask">{t('dashboards.signal.drilldown.outlier.ask')}</ActionButton>
      {asked && !failed && !none && !read.data && <p className="text-sm text-fg-neutral-muted" role="status" data-testid="drilldown-outliers-reading">{t('dashboards.signal.drilldown.reading')}</p>}
      {failed && <p role="alert" className="text-sm text-fg-critical" data-testid="drilldown-outliers-failed">{t('dashboards.signal.drilldown.outlier.failed', { reason: errorText(failed) })}</p>}
      {(none || read.data?.available === false) && <p className="text-sm text-fg-neutral-muted" data-testid="drilldown-outliers-none">{t('dashboards.signal.drilldown.outlier.none')}</p>}
      {rows && (
        <>
          <h2 className="text-subsection-title text-fg-neutral">{t('dashboards.signal.drilldown.outlier.title')}</h2>
          <p className="text-xs text-fg-neutral-muted" data-testid="drilldown-outliers-basis">{t('dashboards.signal.drilldown.outlier.basis', { count: rows.length, series: OUTLIER_SERIES })}</p>
          <Table className="text-left">
            <thead className="text-xs text-fg-neutral-muted">
              <tr>
                <th scope="col" className="py-1 pr-3">{t('dashboards.signal.drilldown.outlier.colMetric')}</th>
                <th scope="col" className="py-1 pr-3 text-right">{t('dashboards.signal.drilldown.outlier.colSeries')}</th>
                <th scope="col" className="py-1 pr-3">{t('dashboards.signal.drilldown.outlier.colOutlier')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.name} className="border-t border-stroke-neutral-subtle" data-testid="drilldown-outliers-row" data-metric={r.name}>
                  <td className="py-1 pr-3 [overflow-wrap:anywhere]">
                    <LinkButton className="text-left" onClick={() => onPick(r.name)} data-testid="drilldown-outliers-pick">{r.name}</LinkButton>
                  </td>
                  <td className="py-1 pr-3 text-right tabular-nums">{r.series}</td>
                  <td className="py-1 pr-3 [overflow-wrap:anywhere]">
                    {r.outliers.length > 0
                      ? t(`dashboards.signal.drilldown.outlier.${r.outliers[0].direction}`, { count: r.outliers.length, series: r.outliers[0].series })
                      : r.differ ? t('dashboards.signal.drilldown.outlier.differ', { count: r.differ.count, series: r.differ.series })
                      : t(r.tooFew ?'dashboards.signal.drilldown.outlier.tooFew' : 'dashboards.signal.drilldown.outlier.alike')}
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        </>
      )}
    </div>
  )
}
