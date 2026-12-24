import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useSearchParams } from 'react-router-dom'
import { Network, RefreshCw } from 'lucide-react'

import { useCluster } from '@/contexts/ClusterContext'
import CustomDropdown from '@/components/CustomDropdown'
import { useAIContext } from '@/hooks/useAIContext'
import { failureFields } from '@/utils/aiContext/readFailure'
import '../strings'
import { appId, appMapLayer, appMapView, isAppKind, rangeOf, SERVICE_MAP_RANGES, toldOf } from './appMap'
import { connectionsTold } from './connections'
import ConnectionsBar from './ConnectionsBar'
import { useConnections } from './useConnections'
import ZonesView from './ZonesView'
import { zonesView } from './zones'
import { useAppMap } from './appMapRead'
import AppMapView from './AppMapView'

// /app-map?namespace=&kind=&name=&range=: the calls of one app with the app in the middle. Nothing is read until an app is
// named in the address (a box of the Service map and a workload's drawer lead here); the one read is the namespace's
// Resource Graph with its calls, whose pods and calls the view draws.
export default function AppMapPage() {
  const { t } = useTranslation()
  const { currentCluster: cluster } = useCluster()
  const [params, setParams] = useSearchParams()
  const namespace = params.get('namespace') ?? ''
  const kind = params.get('kind') ?? ''
  const name = params.get('name') ?? ''
  const range = rangeOf(params.get('range'))
  const named = namespace !== '' && kind !== '' && name !== ''
  const { read, reread } = useAppMap(cluster, namespace, range, named)
  const view = useMemo(() => (read.data ? appMapView(read.data, appId(kind, namespace, name)) : null), [read.data, kind, namespace, name])
  const tab = params.get('view') === 'zones' ? 'zones' : 'calls'
  const [dir, setDir] = useState<'out' | 'in'>('out')
  const conn = useConnections(cluster, { kind, namespace, name }, named && isAppKind(kind))
  const base = !named ? { state: 'no_app' } : read.error ? { state: 'failed' } : view ? toldOf(view) : { state: 'loading' }
  const connState = conn.pending ? 'reading' : conn.failure ? 'failed' : conn.set ? 'read' : 'idle'
  const zoneStats = tab === 'zones' && conn.set ? zonesView(conn.set, conn.zoneMap?.zones ?? null, dir).stats : null
  const told = {
    ...base,
    ...(conn.availability.state !== 'unknown' ? { connections: { available: conn.availability.state === 'ready' ? conn.availability.sources : conn.availability.state, ...connectionsTold(connState, conn.set, conn.pick, conn.failure?.reason) } } : {}),
    ...(zoneStats ? { zones: { tab: true, direction: conn.set?.source === 'hubble' ? dir : 'both', ...(zoneStats.percent === null ? { crossing: 'not_known' } : { crossed: zoneStats.crossed, known: zoneStats.known, percent: zoneStats.percent }), unknown: zoneStats.unknown, ...(conn.zoneMap?.refused ? { zones_unread: 'nodes_refused' } : conn.zoneMap?.failed ? { zones_unread: 'nodes_failed', reason: conn.zoneMap.failed } : {}) } } : {}),
  }
  const failure = read.error ? failureFields('', read.error) : {}
  useAIContext(appMapLayer('base', { cluster, namespace, kind, name, range }, told, failure), [cluster, namespace, kind, name, range, JSON.stringify(told), JSON.stringify(failure)])
  const setTab = (v: string) => {
    const next = new URLSearchParams(params)
    if (v === 'zones') next.set('view', 'zones')
    else next.delete('view')
    setParams(next, { replace: true })
  }
  const setRange = (v: string) => {
    const next = new URLSearchParams(params)
    if (v === '1h') next.delete('range')
    else next.set('range', v)
    setParams(next, { replace: true })
  }
  return (
    <div className="flex flex-col gap-4" data-testid="app-map-page">
      <div className="page-head items-center">
        <div>
          <h1 className="flex items-center gap-3 text-3xl font-medium text-ink">
            <Network aria-hidden className="h-7 w-7 text-slate-400" />
            {t('dashboards.appMap.title')}
          </h1>
          <p className="mt-1 text-sm text-slate-400">{t('dashboards.appMap.about')}</p>
        </div>
        {named && <button type="button" className="btn btn-primary seed-secondary flex items-center gap-2 disabled:opacity-50" onClick={reread} disabled={read.isFetching} data-testid="app-map-refresh"><RefreshCw size={14} aria-hidden /> {t('dashboards.serviceMap.refresh')}</button>}
      </div>
      {named && (
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <span data-testid="app-map-app">{`${kind} ${name} · ${namespace}`}</span>
          <div className="flex items-center gap-2">
            <span>{t('dashboards.serviceMap.range')}</span>
            <CustomDropdown size="sm" className="w-[9rem]" value={range} onChange={setRange} options={SERVICE_MAP_RANGES.map((r) => ({ value: r, label: t(`dashboards.serviceMap.ranges.${r}`) }))} ariaLabel={t('dashboards.serviceMap.range')} testId="app-map-range" />
          </div>
        </div>
      )}
      {named && isAppKind(kind) && (
        <div role="tablist" className="tabs" aria-label={t('dashboards.appMap.title')}>
          {(['calls', 'zones'] as const).map((v) => <button key={v} type="button" role="tab" aria-selected={tab === v} onClick={() => setTab(v)} data-testid={`app-map-tab-${v}`}>{t(`dashboards.appMap.views.${v}`)}</button>)}
        </div>
      )}
      {named && isAppKind(kind) && <ConnectionsBar conn={conn} zones={tab === 'zones'} />}
      {named && tab === 'zones' && isAppKind(kind) ? <ZonesView conn={conn} dir={dir} setDir={setDir} /> : named ? <AppMapView cluster={cluster} namespace={namespace} kind={kind} name={name} range={range} read={read} conn={conn} /> : <p className="text-sm text-slate-400" data-testid="app-map-pick">{t('dashboards.appMap.pick')}</p>}
    </div>
  )
}
