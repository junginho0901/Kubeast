import { useLocation, useNavigate } from 'react-router-dom'
import { useQueries } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { GitCompareArrows } from '@/components/ui/icons'

import { useCluster } from '@/contexts/ClusterContext'
import { ActionButton } from '@/components/ui/ActionButton'
import { Dialog } from '@/components/ui/Dialog'
import { LoadingSection } from '@/components/ui/LoadingSection'
import { ResultSection } from '@/components/ui/ResultSection'
import '../../strings'
import { queryApi } from '../../api'
import { dashboardQueries, traceKey } from '../../queries'
import { errorText } from '../../variableState'
import { compareFromOf, compareIdsOf, withoutCompare } from './compareParam'
import TraceDiffTable from './TraceDiffTable'
import TraceInsights from '../TraceInsights'

// Two traces of a search side by side over any screen while the module is on: ?compare=<a>,<b>. It reads the two traces
// once each, as the person, when it opens: two reads, and none while it stays shut. It sends no screen layer to the chat.
export default function TraceCompareDrawer() {
  const { t } = useTranslation()
  const location = useLocation()
  const navigate = useNavigate()
  const { currentCluster: cluster } = useCluster()
  const ids = compareIdsOf(location.search)
  const from = compareFromOf(location.search)
  const reads = useQueries({
    queries: (ids ?? []).map((id, i) => {
      const of = from[i].cluster ?? cluster
      const source = from[i].source
      return {
        queryKey: traceKey(of, id, undefined, source),
        queryFn: ({ signal }: { signal?: AbortSignal }) => dashboardQueries.run(() => queryApi.trace(of, id, signal, undefined, undefined, undefined, source)),
        enabled: !!cluster,
        retry: false,
        staleTime: 30_000,
        refetchOnWindowFocus: false,
      }
    }),
  })
  if (!ids) return null
  const close = () => navigate({ pathname: location.pathname, search: withoutCompare(location.search), hash: location.hash })
  const failed = reads.find((r) => r.error)
  const [ra, rb] = reads
  return (
    <Dialog
      title={t('dashboards.traces.compare.title')}
      icon={<GitCompareArrows aria-hidden className="h-5 w-5" />}
      size="lg"
      body="scroll"
      onClose={close}
      footer={<ActionButton size="small" className="hit-area-40" onClick={close} data-testid="trace-compare-close">{t('dashboards.traces.close')}</ActionButton>}
      testId="trace-compare"
    >
      {!cluster ? <ResultSection size="small" title={t('dashboards.traces.noCluster')} />
        : failed ? <ResultSection size="small" tone="critical" title={t('dashboards.traces.failed', { reason: errorText(failed.error) })} data-testid="trace-compare-error" />
          : !ra?.data || !rb?.data ? <LoadingSection size={24} label={t('dashboards.traces.loading')} testId="trace-compare-loading" />
            : (
              <div className="flex flex-col gap-3">
                <TraceDiffTable a={ra.data} b={rb.data} />
                <TraceInsights traces={[ra.data, rb.data]} clusters={[from[0].cluster ?? cluster, from[1].cluster ?? cluster]} />
              </div>
            )}
    </Dialog>
  )
}
