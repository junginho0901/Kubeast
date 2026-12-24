import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { LinkButton } from '@/components/ui/LinkButton'
import { ActionButton } from '@/components/ui/ActionButton'
import { RefreshCw } from '@/components/ui/icons'

import { useAIContext } from '@/hooks/useAIContext'
import { failureFields } from '@/utils/aiContext/readFailure'
import type { DrawerTabProps } from '@/modules/contract'
import '../strings'
import { appId, appMapAddress, appMapLayer, appMapView, toldOf } from './appMap'
import { useAppMap } from './appMapRead'
import AppMapView from './AppMapView'

// The workload drawer's "App map" tab: the same view as the screen for the last hour, read once as the tab opens (the tab
// is mounted only while it is shown) and once more for each press on "Read again".
export default function AppMapTab({ kind, name, namespace, cluster }: DrawerTabProps) {
  const { t } = useTranslation()
  const ns = namespace ?? ''
  const { read, reread } = useAppMap(cluster, ns, '1h', ns !== '')
  const view = useMemo(() => (read.data ? appMapView(read.data, appId(kind, ns, name)) : null), [read.data, kind, ns, name])
  const told = read.error ? { state: 'failed' } : view ? toldOf(view) : { state: 'loading' }
  const failure = read.error ? failureFields('', read.error) : {}
  useAIContext(appMapLayer('AppMapTab', { cluster, namespace: ns, kind, name, range: '1h' }, told, failure), [cluster, ns, kind, name, JSON.stringify(told), JSON.stringify(failure)])
  return (
    <section className="flex flex-col gap-3" aria-label={t('dashboards.appMap.title')} data-testid="app-map-tab">
      <div className="flex items-center justify-between gap-2">
        <LinkButton size="xs" href={appMapAddress({ namespace: ns, kind, name, cluster })} data-testid="app-map-open">{t('dashboards.appMap.open')}</LinkButton>
        <ActionButton size="xsmall" className="flex items-center gap-1.5" onClick={reread} loading={read.isFetching} disabled={read.isFetching} data-testid="app-map-tab-refresh"><RefreshCw aria-hidden className="h-3.5 w-3.5" />{t('dashboards.serviceMap.refresh')}</ActionButton>
      </div>
      <AppMapView cluster={cluster} namespace={ns} kind={kind} name={name} range="1h" read={read} />
    </section>
  )
}
