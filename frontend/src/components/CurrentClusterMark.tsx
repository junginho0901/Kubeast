import { useCluster } from '@/contexts/ClusterContext'
import { useClusterList } from '@/hooks/useAccessibleClusterSelection'
import ClusterMark from './ClusterMark'

/** The label of the cluster the person is on, for a window that changes or deletes something there; nothing for a cluster with no label. */
export default function CurrentClusterMark() {
  const { currentCluster } = useCluster()
  const clusters = useClusterList().data
  return <ClusterMark mark={clusters?.find((c) => c.id === currentCluster)?.display_mark} />
}
