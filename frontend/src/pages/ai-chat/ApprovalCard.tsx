import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, Check, X } from '@/components/ui/icons'
import { Accordion } from '@/components/ui/Accordion'
import { ActionButton } from '@/components/ui/ActionButton'
import { Badge } from '@/components/ui/Badge'
import { Callout } from '@/components/ui/Callout'
import type { CalloutTone } from '@/components/ui/calloutTone'
import { TextField } from '@/components/ui/TextField'

import { aiApi, type ToolApproval } from '@/services/api/ai'
import { APPROVALS_ENDED_EVENT, endedApprovals } from '@/services/approvalEvents'

import { approvalResult } from './approvalResult'
import { DashboardPlanTable } from '@/components/DashboardPlanTable'
import { planOf } from '@/components/dashboardPlan'
import { DraftPreviewLink } from './DraftPreviewLink'
import { namesNoNamespace } from './noNamespace'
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

const statusTones: Record<ToolApproval['status'], CalloutTone> = {
  pending: 'warning',
  approved: 'informative',
  executed: 'positive',
  failed: 'critical',
  rejected: 'neutral',
  expired: 'neutral',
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
      setError(e?.response?.data?.detail || e?.message || t('aiChat.approval.requestFailed', 'The request failed. Reload to check its state.'))
      // refused because it is no longer pending (a newer card replaced it, it expired): show how it ended
      if (e?.response?.status === 409) aiApi.getToolApproval(approvalId).then(setApproval).catch(() => undefined)
    } finally {
      setBusy(null)
    }
  }

  return (
    <Callout
      tone={statusTones[status]}
      data-testid="tool-approval-card"
      data-approval-status={status}
      className="block not-prose mt-3"
    >
      <div className="flex flex-wrap items-center gap-2">
        <AlertTriangle className="h-4 w-4 shrink-0 text-fg-warning" />
        <span className="font-semibold">{t('aiChat.approval.title', 'This action changes the cluster')}</span>
        <Badge className="ml-auto">
          {t(`aiChat.approval.status.${status}`, status)}
        </Badge>
      </div>
      <div className="mt-1 text-xs text-fg-neutral break-all">
        <code className="text-fg-neutral">{tool}</code>
        {shownCluster && (
          <>
            {' · '}
            {t('aiChat.approval.cluster', 'cluster')} <code className="text-fg-neutral">{shownCluster}</code>
          </>
        )}
      </div>
      {status === 'pending' && namesNoNamespace(tool, shownArgs) && (
        <p className="mt-1 text-xs text-fg-neutral" data-testid="approval-no-namespace">
          {t('aiChat.approval.noNamespace', 'No namespace is named: only cluster-wide objects can change.')}
        </p>
      )}
      {shownPlan && <DashboardPlanTable plan={shownPlan} />}
      {Object.keys(shownArgs).length > 0 && (shownPlan
        ? (
          <Accordion className="mt-2" data-testid="tool-approval-document" title={t('aiChat.plan.document', 'The document as it will be sent')}>
            <ArgsBlock value={shownArgs} />
          </Accordion>
        )
        : <ArgsBlock value={shownArgs} />)}
      {status === 'pending' && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <ActionButton
            variant="brandSolid"
            size="small"
            onClick={() => decide('approve')}
            disabled={busy !== null}
            loading={busy === 'approve'}
            prefixIcon={<Check className="h-3.5 w-3.5" />}
          >
            {t('aiChat.approval.approve', 'Approve and run')}
          </ActionButton>
          <ActionButton
            size="small"
            onClick={() => (reason === null ? setReason('') : decide('reject'))}
            disabled={busy !== null}
            loading={busy === 'reject'}
            data-testid="approval-reject"
            prefixIcon={<X className="h-3.5 w-3.5" />}
          >
            {reason === null ? t('aiChat.approval.reject', 'Reject') : t('aiChat.approval.rejectConfirm', 'Reject')}
          </ActionButton>
          {reason !== null && (
            <ActionButton size="small" onClick={() => setReason(null)} disabled={busy !== null}>
              {t('aiChat.approval.rejectBack', 'Back')}
            </ActionButton>
          )}
          {tool === PREVIEW_TOOL && reason === null && <DraftPreviewLink approvalId={approvalId} tool={tool} status={status} cluster={shownCluster} />}
          {reason === null && <span className="text-t1 text-fg-neutral-muted">{t('aiChat.approval.hint', 'Runs as you, with the arguments shown above.')}</span>}
          {reason !== null && (
            <TextField
              size="small"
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
              className="basis-full"
            />
          )}
        </div>
      )}
      {result?.sentence && <p className="mt-2 text-xs text-fg-neutral">{result.text}</p>}
      {result && (!result.sentence || result.output) && (
        <Callout className="mt-2"><pre className="max-h-64 overflow-auto text-xs text-fg-neutral">{result.output ?? result.text}</pre></Callout>
      )}
      {error && <div className="mt-2 text-xs text-fg-critical-contrast">{error}</div>}
    </Callout>
  )
}

function ArgsBlock({ value }: { value: Record<string, unknown> }) {
  return (
    <Callout className="mt-2">
      <pre className="max-h-48 overflow-auto text-xs text-fg-neutral">{JSON.stringify(value, null, 2)}</pre>
    </Callout>
  )
}
