import i18next from 'i18next'
import { useContext, useState } from 'react'
import { DockWindowContext } from '@/components/dock/DockWindowContext'
import { useCluster } from '@/contexts/ClusterContext'
import { getCurrentClusterID } from '@/services/clusterRef'

/**
 * How a window of one object sends a write: the request names the cluster the window opened on, and nothing is sent once
 * another one is selected. A window opened with none selected names none, and sends only while none is selected.
 */
export function useWindowWrite() {
  const { currentCluster } = useCluster()
  const dockWindow = useContext(DockWindowContext)
  const [opened] = useState(dockWindow?.cluster ?? currentCluster)
  return <T,>(write: (cluster: string | undefined) => Promise<T>): Promise<T> => {
    if (getCurrentClusterID() !== opened) {
      return Promise.reject(new Error(i18next.t('bulk.clusterChanged', { defaultValue: 'The cluster was changed.' })))
    }
    return write(opened || undefined)
  }
}
