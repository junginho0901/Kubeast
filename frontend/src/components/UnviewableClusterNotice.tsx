import { useTranslation } from 'react-i18next'
import { ActionButton } from '@/components/ui/ActionButton'
import { Callout } from '@/components/ui/Callout'
import { useCluster } from '@/contexts/ClusterContext'
import { useClusterList } from '@/hooks/useAccessibleClusterSelection'
import { useAIContext } from '@/hooks/useAIContext'

// The same words for a cluster without a grant and one that does not exist: neither says whether it is there.
export function UnviewableClusterNotice() {
  const { t } = useTranslation()
  const { currentCluster, refusedAddress, dismissRefusedAddress } = useCluster()
  const { data: clusters } = useClusterList()
  const name = clusters?.find((c) => c.id === currentCluster)?.display_name || currentCluster
  const said = refusedAddress ? t('cluster.unviewable', { defaultValue: "You can't view the cluster that was asked for. {{name}} is shown instead.", name }) : ''
  // told to the floating chat too, so it does not answer as if this were the cluster asked for
  useAIContext(said ? { source: 'UnviewableCluster', part: true, summary: said, data: { notice: 'unviewable_cluster', shown_cluster: currentCluster } } : null, [said, currentCluster])
  if (!said) return null
  return (
    <Callout
      tone="warning"
      role="status"
      data-testid="unviewable-cluster"
      className="mb-4 shrink-0"
      action={(
        <ActionButton size="xsmall" className="hit-area-40" onClick={dismissRefusedAddress}>
          {t('common.close', { defaultValue: 'Close' })}
        </ActionButton>
      )}
    >
      {said}
    </Callout>
  )
}
