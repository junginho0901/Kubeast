import { classifyReadFailure } from '@/utils/aiContext/readFailure'
import { failureText } from '@/utils/failureText'

// The node list was not read: the map's NotReady marks and its legend come from it, so they are not drawn. A refusal
// (a grant limited to namespaces cannot list nodes) is one quiet line; a read that did not answer is an alert with a
// Retry, since the list is not asked again by itself.
export function ClusterNodesNotRead({ error, onRetry, tr }: {
  error: unknown
  onRetry: () => void
  tr: (key: string, fallback: string, options?: Record<string, any>) => string
}) {
  if (classifyReadFailure(error).refused) {
    return (
      <p className="text-xs text-slate-400" data-testid="cluster-view-nodes-refused">
        {tr('clusterView.nodesRefused', 'Node status is not shown: you may not list nodes.')}
      </p>
    )
  }
  return (
    <p className="flex flex-wrap items-center gap-3 text-xs text-notice-text-failed break-words" role="alert" data-testid="cluster-view-nodes-error">
      {tr('clusterView.nodesNotRead', 'Node status could not be read, so NotReady nodes are not marked: {{reason}}', { reason: failureText(error) })}
      <button type="button" onClick={onRetry} className="rounded-lg border border-control px-2 py-1 text-xs text-slate-200 hover:bg-slate-700" data-testid="cluster-view-nodes-retry">
        {tr('common.retry', 'Retry')}
      </button>
    </p>
  )
}
