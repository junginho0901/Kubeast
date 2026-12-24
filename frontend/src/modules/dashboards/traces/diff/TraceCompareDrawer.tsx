import { useLocation, useNavigate } from 'react-router-dom'
import { useQueries } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { GitCompareArrows } from 'lucide-react'

import { useCluster } from '@/contexts/ClusterContext'
import { ModalFrame } from '@/components/ModalFrame'
import { modalButton } from '@/components/modalStyles'
import '../../strings'
import { queryApi } from '../../api'
import { dashboardQueries, traceKey } from '../../queries'
import { errorText } from '../../variableState'
import { compareIdsOf, withoutCompare } from './compareParam'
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
  const reads = useQueries({
    queries: (ids ?? []).map((id) => ({
      queryKey: traceKey(cluster, id),
      queryFn: ({ signal }: { signal?: AbortSignal }) => dashboardQueries.run(() => queryApi.trace(cluster, id, signal)),
      enabled: !!cluster,
      retry: false,
      staleTime: 30_000,
      refetchOnWindowFocus: false,
    })),
  })
  if (!ids) return null
  const close = () => navigate({ pathname: location.pathname, search: withoutCompare(location.search), hash: location.hash })
  const failed = reads.find((r) => r.error)
  const [ra, rb] = reads
  return (
    <ModalFrame
      title={t('dashboards.traces.compare.title')}
      icon={<GitCompareArrows aria-hidden className="h-5 w-5" />}
      size="lg"
      body="scroll"
      onClose={close}
      footer={<button type="button" className={modalButton.primary} onClick={close} data-testid="trace-compare-close">{t('dashboards.traces.close')}</button>}
      testId="trace-compare"
    >
      {!cluster ? <p className="text-sm text-slate-400">{t('dashboards.traces.noCluster')}</p>
        : failed ? <p className="text-sm text-notice-text-failed" role="alert" data-testid="trace-compare-error">{t('dashboards.traces.failed', { reason: errorText(failed.error) })}</p>
          : !ra?.data || !rb?.data ? <p className="text-sm text-slate-400" data-testid="trace-compare-loading">{t('dashboards.traces.loading')}</p>
            : (
              <div className="flex flex-col gap-3">
                <TraceDiffTable a={ra.data} b={rb.data} />
                <TraceInsights traces={[ra.data, rb.data]} cluster={cluster} />
              </div>
            )}
    </ModalFrame>
  )
}
