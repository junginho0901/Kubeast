import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api } from '@/services/api'
import { useAIContext } from '@/hooks/useAIContext'
import { useClusterFeatures } from '@/hooks/usePrometheusQuery'
import DiffView from '@/pages/helm/modals/DiffView'
import { isClusterGone } from '@/utils/clusterGone'
import { failureText } from '@/utils/failureText'

interface Props {
  namespace: string
  name: string
  kind: string
  // absent: the revision before `to`
  from?: number
  // absent: the newest revision
  to?: number
}

// What differs between the pod templates of two revisions Kubernetes still keeps (features.timelineDiff, alpha). The
// server masks environment values, so the diff says a value changed and never what it was. Draws nothing while the
// switch is off.
export default function RevisionDiffPanel({ namespace, name, kind, from, to }: Props) {
  const { t } = useTranslation()
  const on = useClusterFeatures().data?.timelineDiff?.enabled === true
  const q = useQuery({
    queryKey: ['workload-revision-diff', kind, namespace, name, from ?? 0, to ?? 0],
    queryFn: () => api.getWorkloadRevisionDiff(namespace, name, kind, from, to),
    enabled: on,
    retry: false,
  })
  const d = q.data
  const status = (q.error as { response?: { status?: number } } | null)?.response?.status
  const noEarlier = q.isError && status === 404 && !isClusterGone(q.error)
  useAIContext(on && !q.isLoading ? {
    source: 'RevisionDiffPanel', part: true,
    summary: `pod template diff — ${kind} ${namespace}/${name}`,
    data: d
      ? { from: d.from, to: d.to, identical: d.identical, masked_only: d.masked_only === true, truncated: d.truncated === true, too_large: d.too_large === true, diff: d.diff }
      : { error: noEarlier ? 'revision not kept' : 'could not compare' },
  } : null, [on, q.isLoading, d, noEarlier, kind, namespace, name])
  if (!on) return null
  if (q.isLoading) {
    return <p className="text-xs text-fg-neutral-muted py-2" data-testid="revision-diff-loading">{t('revisionDiff.loading', 'Reading the revisions…')}</p>
  }
  if (noEarlier) {
    return <p className="text-xs text-fg-neutral-muted py-2" data-testid="revision-diff-none-kept">{t('revisionDiff.notKept', 'The revision before this one is no longer kept, or this is the first one.')}</p>
  }
  if (q.isError) {
    return <p className="text-xs text-fg-warning py-2" role="alert" data-testid="revision-diff-error">{t('revisionDiff.failed', 'The revisions could not be compared. Kubernetes keeps only the newest ones (revisionHistoryLimit), and reading them needs your list permission on ReplicaSets or ControllerRevisions.')} <span className="[overflow-wrap:anywhere]" data-testid="revision-diff-reason">{failureText(q.error)}</span></p>
  }
  if (!d) return null
  return (
    <div className="mt-3 space-y-2" data-testid="revision-diff">
      <p className="text-xs text-fg-neutral-muted">
        {t('revisionDiff.heading', 'Pod template: revision {{from}} to revision {{to}}', { from: d.from, to: d.to })}
      </p>
      {d.identical ? (
        <p className="text-xs text-fg-neutral-muted" data-testid="revision-diff-identical">{t('revisionDiff.identical', 'The two pod templates are the same.')}</p>
      ) : d.masked_only ? (
        <p className="text-xs text-fg-neutral-muted" data-testid="revision-diff-masked-only">{t('revisionDiff.maskedOnly', 'The two pod templates differ only in a masked value, so no difference can be shown.')}</p>
      ) : d.too_large ? (
        <p className="text-xs text-fg-warning" data-testid="revision-diff-too-large">{t('revisionDiff.tooLarge', 'The two pod templates differ in too many lines to compare, so no diff is made.')}</p>
      ) : (
        <DiffView diff={d.diff} />
      )}
      {d.truncated && !d.too_large && <p className="text-xs text-fg-warning">{t('revisionDiff.truncated', 'The diff is cut at 256 KiB.')}</p>}
      <p className="text-t1 text-fg-neutral-subtle">{t('revisionDiff.masked', 'Environment variable values are not shown; a changed one reads "<REDACTED:changed>". Command arguments that look like credentials are hidden too, and a change to one is not marked when other lines change with it.')}</p>
    </div>
  )
}
