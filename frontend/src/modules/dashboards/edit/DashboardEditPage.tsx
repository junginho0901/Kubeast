import { useState } from 'react'
import { Navigate, useParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { api } from '@/services/api'
import '../strings'
import { mayOnlyView } from '../access'
import { draftKey, loadDraft, sessionStore } from './docHistory'
import { dashboardsApi } from '../api'
import type { DashboardEnvelope } from '../model'
import { errorText } from '../variableState'
import { useAIContext } from '@/hooks/useAIContext'
import { unreadableLayer, unreadableState } from '../screenLayers'
import { LinkButton } from '@/components/ui/LinkButton'
import { LoadingSection } from '@/components/ui/LoadingSection'
import { ResultSection } from '@/components/ui/ResultSection'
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
  const me = useQuery({ queryKey: ['me'], queryFn: api.me, retry: false, staleTime: 30_000 })
  // one that is gone, or no longer shared with the person (404), goes too unless the editor holds changes on it
  const gone = failedStatus === 404
  const mine = held && held.dashboard.metadata.id === id ? held : undefined
  const shown = failedStatus === 403 ? undefined : mine ?? (gone ? undefined : one.data)
  useAIContext(id && one.isError && !shown ? unreadableLayer('dashboard_edit', id, unreadableState(failedStatus), errorText(one.error)) : null, [id, one.isError, one.error, failedStatus, !shown])
  if (!id) return <DashboardEditor envelope={null} />
  // "view only" for this person: the edit address goes to the view, which says why. Changes held here, or kept in this
  // tab, stay on the editor, which offers no Save but a copy.
  if (shown && !mine && shown.can_edit === false) {
    if (me.isPending) return <LoadingSection label={t('dashboards.view.loading')} testId="dashboard-loading" />
    if (mayOnlyView(me.data, shown, shown.dashboard.metadata.scope.cluster || '*') && !loadDraft(sessionStore(), draftKey(id), null, me.data?.id)) return <Navigate to={`/dashboards/${encodeURIComponent(id)}`} replace state={{ viewOnly: true }} />
  }
  if (!shown) {
    if (one.isPending) return <LoadingSection label={t('dashboards.view.loading')} testId="dashboard-loading" />
    return (
      <ResultSection
        size="large"
        tone="critical"
        data-testid="dashboard-unreadable"
        title={failedStatus === 404 ? t('dashboards.error.notFound') : failedStatus === 403 ? t('dashboards.error.refused', { reason: errorText(one.error) }) : t('dashboards.error.failed', { reason: errorText(one.error) })}
        action={<LinkButton to="/dashboards" size="xs">{t('dashboards.view.back')}</LinkButton>}
      />
    )
  }
  return <DashboardEditor key={`${id}:${shown.dashboard.metadata.version ?? 0}`} envelope={shown} latest={one.data} readFailed={one.isError ? errorText(one.error) : ''} gone={gone} onRetry={() => void one.refetch()} onHold={setHeld} />
}
