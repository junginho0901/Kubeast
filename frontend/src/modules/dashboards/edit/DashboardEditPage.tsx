import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import '../strings'
import { dashboardsApi } from '../api'
import type { DashboardEnvelope } from '../model'
import { errorText } from '../variableState'
import { useAIContext } from '@/hooks/useAIContext'
import { unreadableLayer, unreadableState } from '../screenLayers'
import DashboardEditor from './DashboardEditor'

// /dashboards/new and /dashboards/:id/edit: a new dashboard, or one read as the view reads it. The editor starts again
// from the dashboard as it is read after another save (its version is in the key).
export default function DashboardEditPage() {
  const { t } = useTranslation()
  const { id } = useParams()
  const one = useQuery({ queryKey: ['dashboards', 'one', id ?? ''], queryFn: () => dashboardsApi.get(id ?? ''), retry: false, enabled: !!id })
  const failedStatus = (one.error as { response?: { status?: number } } | null)?.response?.status
  // the version the editor holds changes (or an open window) on: a read behind it does not start the editor again
  const [held, setHeld] = useState<DashboardEnvelope | null>(null)
  // one that is gone, or no longer shared with the person (404), goes too unless the editor holds changes on it
  const gone = failedStatus === 404
  const mine = held && held.dashboard.metadata.id === id ? held : undefined
  const shown = failedStatus === 403 ? undefined : mine ?? (gone ? undefined : one.data)
  useAIContext(id && one.isError && !shown ? unreadableLayer('dashboard_edit', id, unreadableState(failedStatus), errorText(one.error)) : null, [id, one.isError, one.error, failedStatus, !shown])
  if (!id) return <DashboardEditor envelope={null} />
  if (!shown) {
    if (one.isPending) return <p className="p-6 text-sm text-notice-text-waiting" data-testid="dashboard-loading">{t('dashboards.view.loading')}</p>
    return (
      <div className="flex flex-col gap-3 p-6" data-testid="dashboard-unreadable">
        <Link to="/dashboards" className="w-fit rounded-sm text-xs text-primary-400 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-400">{t('dashboards.view.back')}</Link>
        <p className="text-sm text-notice-text-failed">
          {failedStatus === 404 ? t('dashboards.error.notFound') : failedStatus === 403 ? t('dashboards.error.refused', { reason: errorText(one.error) }) : t('dashboards.error.failed', { reason: errorText(one.error) })}
        </p>
      </div>
    )
  }
  return <DashboardEditor key={`${id}:${shown.dashboard.metadata.version ?? 0}`} envelope={shown} latest={one.data} readFailed={one.isError ? errorText(one.error) : ''} gone={gone} onRetry={() => void one.refetch()} onHold={setHeld} />
}
