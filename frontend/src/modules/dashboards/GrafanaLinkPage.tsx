import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Link as RouterLink, Navigate, useLocation, useParams } from 'react-router-dom'

import { useCluster } from '@/contexts/ClusterContext'
import { useAIContext } from '@/hooks/useAIContext'
import { errorText } from './variableState'
import { grafanaLinkLayer, unreadableState } from './screenLayers'
import { formatTime } from '@/utils/time'
import './strings'
import { dashboardsApi } from './api'
import { pickByUid, storedDashboardPath } from './panels/dataLinks'

// /dashboards/grafana/:uid: where a link to a Grafana dashboard (`/d/<uid>`) of an imported dashboard leads. The list is asked
// for the dashboards imported with that uid (the same visibility rules as any list). The one of the cluster the person is on
// is opened with the link's query; when several fit the person chooses, and with none the page says so. Nothing else is read
// and nothing is stored.
export default function GrafanaLinkPage() {
  const { t } = useTranslation()
  const { uid = '' } = useParams()
  const { search } = useLocation()
  const { currentCluster } = useCluster()
  const found = useQuery({ queryKey: ['dashboards', 'grafana-uid', uid], queryFn: ({ signal }) => dashboardsApi.list({ uid }, signal), retry: false, staleTime: 15_000, refetchOnWindowFocus: false })
  const query = search.replace(/^\?/, '')
  const picked = pickByUid(found.data?.items ?? [], currentCluster ?? '')
  const goPath = picked && 'go' in picked ? storedDashboardPath(picked.go.id, query) : null
  // the page that stays says why: a failed look-up (with its reason), dashboards to choose from, or none; a link that goes on has nothing to tell
  const state = found.isError ? (unreadableState((found.error as { response?: { status?: number } } | null)?.response?.status) === 'refused' ? 'refused' : 'failed') : picked && 'choose' in picked ? 'choose' : goPath ? null : 'not_found'
  const reason = found.isError ? errorText(found.error) : ''
  useAIContext(!found.isPending && state ? grafanaLinkLayer(uid, state, reason, picked && 'choose' in picked ? picked.choose.length : 0) : null, [uid, found.isPending, state, reason, picked && 'choose' in picked ? picked.choose.length : 0])
  if (found.isPending) return <p className="p-6 text-sm text-notice-text-waiting" data-testid="dashboard-loading">{t('dashboards.view.loading')}</p>
  if (found.isError) return <p className="p-6 text-sm text-notice-text-failed" role="status" data-testid="dashboard-grafana-link-failed">{t('dashboards.view.linkedLookupFailed', { reason })}</p>
  if (goPath) return <Navigate to={goPath} replace />
  if (picked && 'choose' in picked) {
    return (
      <div className="flex flex-col gap-2 p-6 text-sm" data-testid="dashboard-grafana-link-choose">
        <p className="text-ink">{t('dashboards.view.linkedChoose')}</p>
        <ul className="flex flex-col gap-1">
          {picked.choose.map((d) => (
            <li key={d.id}>
              <RouterLink to={storedDashboardPath(d.id, query) ?? `/dashboards/${d.id}`} className="rounded-sm text-primary-400 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-400" data-testid="dashboard-grafana-link-choice">{d.title}</RouterLink>
              <span className="text-xs text-slate-400"> · {d.scope.cluster} · {formatTime(d.updated_at)}</span>
            </li>
          ))}
        </ul>
      </div>
    )
  }
  return <p className="p-6 text-sm text-notice-text-failed" role="status" data-testid="dashboard-grafana-link-missing">{t('dashboards.view.linkedNotFound')}</p>
}
