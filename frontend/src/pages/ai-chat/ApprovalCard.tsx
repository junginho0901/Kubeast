import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, Check, Loader2, X } from 'lucide-react'

import { aiApi, type ToolApproval } from '@/services/api/ai'
import { APPROVALS_ENDED_EVENT, endedApprovals } from '@/services/approvalEvents'

import { approvalResult } from './approvalResult'
import { DashboardPlanTable } from '@/components/DashboardPlanTable'
import { planOf } from '@/components/dashboardPlan'
import { DraftPreviewLink } from './DraftPreviewLink'
import { PREVIEW_TOOL } from '@/utils/draftPreview'
import { isImeKey } from '@/utils/ime'

// H2: a write tool the model asked for is executed only after the user
// approves it here. The card shows exactly what will run (tool, cluster,
// arguments) and the outcome afterwards; status comes from the server so a
// reloaded session shows the truth. A dashboards builder's write shows its
// plan first (DashboardPlanTable), the document it sends folded below it.

interface Props {
  approvalId: string
  tool: string
  args?: Record<string, unknown>
  cluster?: string
  initialStatus?: ToolApproval['status']
  plan?: unknown
}

// a rejection's reason: the server takes 500 characters and masks credentials as for a question
const REASON_MAX = 500

const statusStyles: Record<ToolApproval['status'], string> = {
  pending: 'border-amber-500/40 bg-amber-500/10',
  approved: 'border-primary-500/40 bg-primary-500/10',
  executed: 'border-emerald-500/40 bg-emerald-500/10',
  failed: 'border-red-500/40 bg-red-500/10',
  rejected: 'border-slate-600 bg-slate-800/60',
  expired: 'border-slate-600 bg-slate-800/60',
}

export function ApprovalCard({ approvalId, tool, args, cluster, initialStatus, plan }: Props) {
  const { t } = useTranslation()
  const [approval, setApproval] = useState<ToolApproval | null>(null)
  const [busy, setBusy] = useState<'approve' | 'reject' | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    const read = () => {
      aiApi
        .getToolApproval(approvalId)
        .then((a) => {
          if (!cancelled) setApproval(a)
        })
        .catch(() => {
          /* keep the status it has; the card still shows what was asked */
        })
    }
    read()
    // a newer card of the dashboards builder replaced this one: read how it ended
    const onEnded = (e: Event) => {
      if (endedApprovals(e).includes(approvalId)) read()
    }
    window.addEventListener(APPROVALS_ENDED_EVENT, onEnded)
    return () => {
      cancelled = true
      window.removeEventListener(APPROVALS_ENDED_EVENT, onEnded)
    }
  }, [approvalId])

  const status: ToolApproval['status'] = approval?.status ?? initialStatus ?? 'pending'
  const shownArgs = approval?.args ?? args ?? {}
  const shownCluster = approval?.cluster ?? cluster ?? ''
  // an expired card says why only when ai-service wrote a reason (a newer card replaced it)
  const result = status === 'executed' || status === 'failed' || status === 'expired' ? approvalResult(approval, t) : null
  const shownPlan = planOf(plan)

  // null while the card asks for nothing; a string once Reject was pressed: the reason field is open
  const [reason, setReason] = useState<string | null>(null)

  const decide = async (kind: 'approve' | 'reject') => {
    setBusy(kind)
    setError(null)
    try {
      const next = kind === 'approve' ? await aiApi.approveToolCall(approvalId) : await aiApi.rejectToolCall(approvalId, reason ?? undefined)
      setApproval(next)
    } catch (e: any) {
      setError(e?.response?.data?.detail || e?.message || t('aiChat.approval.requestFailed', 'request failed'))
      // refused because it is no longer pending (a newer card replaced it, it expired): show how it ended
      if (e?.response?.status === 409) aiApi.getToolApproval(approvalId).then(setApproval).catch(() => undefined)
    } finally {
      setBusy(null)
    }
  }

  return (
    <div
      data-testid="tool-approval-card"
      data-approval-status={status}
      className={`not-prose mt-3 rounded-lg border px-3 py-2 text-sm ${statusStyles[status]}`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
        <span className="font-semibold">{t('aiChat.approval.title', 'This action changes the cluster')}</span>
        <span className="ml-auto rounded-full border border-slate-600 px-2 py-0.5 text-[11px] text-slate-300">
          {t(`aiChat.approval.status.${status}`, status)}
        </span>
      </div>
      <div className="mt-1 text-xs text-slate-300 break-all">
        <code className="text-slate-100">{tool}</code>
        {shownCluster && (
          <>
            {' · '}
            {t('aiChat.approval.cluster', 'cluster')} <code className="text-slate-100">{shownCluster}</code>
          </>
        )}
      </div>
      {shownPlan && <DashboardPlanTable plan={shownPlan} />}
      {Object.keys(shownArgs).length > 0 && (shownPlan
        ? (
          <details className="mt-2" data-testid="tool-approval-document">
            <summary className="min-h-6 w-fit cursor-pointer rounded-sm text-xs text-slate-300 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-400">
              {t('aiChat.plan.document', 'The document as it will be sent')}
            </summary>
            <pre className="mt-2 max-h-48 overflow-auto rounded-lg bg-slate-950/60 p-2 text-xs text-slate-200">
              {JSON.stringify(shownArgs, null, 2)}
            </pre>
          </details>
        )
        : (
          <pre className="mt-2 max-h-48 overflow-auto rounded-lg bg-slate-950/60 p-2 text-xs text-slate-200">
            {JSON.stringify(shownArgs, null, 2)}
          </pre>
        ))}
      {status === 'pending' && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => decide('approve')}
            disabled={busy !== null}
            className="inline-flex items-center gap-1 rounded-lg bg-emerald-700 hover-shade px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
          >
            {busy === 'approve' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
            {t('aiChat.approval.approve', 'Approve and run')}
          </button>
          <button
            type="button"
            onClick={() => (reason === null ? setReason('') : decide('reject'))}
            disabled={busy !== null}
            data-testid="approval-reject"
            className="btn-row inline-flex items-center gap-1 px-3 py-1.5 text-xs disabled:opacity-50"
          >
            {busy === 'reject' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <X className="h-3.5 w-3.5" />}
            {reason === null ? t('aiChat.approval.reject', 'Reject') : t('aiChat.approval.rejectConfirm', 'Reject')}
          </button>
          {reason !== null && (
            <button type="button" onClick={() => setReason(null)} disabled={busy !== null} className="btn-row px-3 py-1.5 text-xs disabled:opacity-50">
              {t('aiChat.approval.rejectBack', 'Back')}
            </button>
          )}
          {tool === PREVIEW_TOOL && reason === null && <DraftPreviewLink approvalId={approvalId} tool={tool} status={status} cluster={shownCluster} />}
          {reason === null && <span className="text-[11px] text-slate-400">{t('aiChat.approval.hint', 'Runs as you, with the arguments shown above.')}</span>}
          {reason !== null && (
            <input
              value={reason}
              onChange={(e) => setReason(e.target.value.slice(0, REASON_MAX))}
              maxLength={REASON_MAX}
              autoFocus
              aria-label={t('aiChat.approval.reasonLabel', 'Why reject? (optional, the AI reads it on the next turn)')}
              placeholder={t('aiChat.approval.reasonPlaceholder', 'Why reject? (optional)')}
              data-testid="approval-reject-reason"
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !isImeKey(e) && busy === null) decide('reject')
              }}
              className="basis-full rounded-lg border border-hairline bg-slate-900 px-2 py-1 text-xs text-ink"
            />
          )}
        </div>
      )}
      {result?.sentence && <p className="mt-2 text-xs text-slate-200">{result.text}</p>}
      {result && (!result.sentence || result.output) && (
        <pre className="mt-2 max-h-64 overflow-auto rounded-lg bg-slate-950/60 p-2 text-xs text-slate-200">{result.output ?? result.text}</pre>
      )}
      {error && <div className="mt-2 text-xs text-red-300">{error}</div>}
    </div>
  )
}
