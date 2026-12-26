import { useTranslation } from 'react-i18next'
import { ActionButton } from '@/components/ui/ActionButton'
import { Callout } from '@/components/ui/Callout'
import { useCluster } from '@/contexts/ClusterContext'
import { useClusterList } from '@/hooks/useAccessibleClusterSelection'

// The same words for a cluster without a grant and one that does not exist: neither says whether it is there.
export function UnviewableClusterNotice() {
  const { t } = useTranslation()
  const { currentCluster, refusedAddress, dismissRefusedAddress } = useCluster()
  const { data: clusters } = useClusterList()
  if (!refusedAddress) return null
  const name = clusters?.find((c) => c.id === currentCluster)?.display_name || currentCluster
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
      {t('cluster.unviewable', { defaultValue: "You can't view the cluster that was asked for. {{name}} is shown instead.", name })}
    </Callout>
  )
}
