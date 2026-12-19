import { classifyReadFailure } from '@/utils/aiContext/readFailure'
import { failureText } from '@/utils/failureText'

// The node map's first read that was refused or did not answer. The map stops asking after that, so it says why and
// offers the read again (a press is the only request).
export function ClusterMapError({ error, onRetry, tr }: {
  error: unknown
  onRetry: () => void
  tr: (key: string, fallback: string, options?: Record<string, any>) => string
}) {
  const refused = !!classifyReadFailure(error).refused
  return (
    <div className="flex flex-col items-center justify-center min-h-[200px] gap-3 text-center text-slate-300 break-words" role="alert" data-testid={refused ? 'cluster-view-refused' : 'cluster-view-error'}>
      <p>
        {refused
          ? tr('common.forbiddenEmpty', 'You do not have permission to view {{resource}} in this cluster.', { resource: 'Cluster View' })
          : tr('common.readFailed', 'Could not read the list: {{reason}}', { reason: failureText(error) })}
      </p>
      <button type="button" onClick={onRetry} className="btn btn-secondary text-sm" data-testid="cluster-view-retry">
        {tr('common.retry', 'Retry')}
      </button>
    </div>
  )
}
