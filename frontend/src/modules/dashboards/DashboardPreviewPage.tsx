import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { useParams } from 'react-router-dom'

import { useAIContext } from '@/hooks/useAIContext'
import { aiApi } from '@/services/api/ai'
import './strings'
import { DashboardView } from './DashboardViewPage'
import { fillLinkedVariables } from './libraryVariables'
import { draftEnvelope } from './preview'
import { previewLayer, unreadableState } from './screenLayers'
import { errorText } from './variableState'

// The draft a waiting card holds, its linked variables filled in as the person so that their panels are read; null when
// the card is no draft to draw.
async function readDraft(approvalId: string) {
  const envelope = draftEnvelope(await aiApi.getToolApproval(approvalId))
  return envelope && { ...envelope, dashboard: await fillLinkedVariables(envelope.dashboard) }
}

// /dashboards/preview/:approvalId: the draft a waiting approval card of the AI's dashboards_create holds, drawn as a
// dashboard before it is approved. One read of the person's own approval (another's is not found); the panels are read as
// the person on the query pool, as for any dashboard, and nothing is stored.
export default function DashboardPreviewPage() {
  const { t } = useTranslation()
  const { approvalId = '' } = useParams()
  const approval = useQuery({ queryKey: ['dashboards', 'preview', approvalId], queryFn: () => readDraft(approvalId), retry: false, staleTime: 60_000, refetchOnWindowFocus: false })
  const status = (approval.error as { response?: { status?: number } } | null)?.response?.status
  const failedRead = approval.isError && status !== 404
  const envelope = approval.data ?? null
  // a draft that is not drawn says why; a drawn one is the dashboard view's to tell
  useAIContext(failedRead ? previewLayer(approvalId, unreadableState(status) === 'refused' ? 'refused' : 'failed', errorText(approval.error)) : !approval.isPending && !envelope ? previewLayer(approvalId, 'missing', '') : null, [approvalId, failedRead, approval.isPending, approval.error, status, !!envelope])
  if (approval.isPending) return <p className="text-sm text-fg-neutral-muted" data-testid="dashboard-loading">{t('dashboards.view.loading')}</p>
  if (failedRead) return <p className="text-sm text-fg-critical" data-testid="dashboard-preview-failed">{t('dashboards.temporary.previewFailed', { reason: errorText(approval.error) })}</p>
  if (!envelope) return <p className="text-sm text-fg-critical" data-testid="dashboard-preview-missing">{t('dashboards.temporary.previewMissing')}</p>
  return <DashboardView envelope={envelope} preview />
}
