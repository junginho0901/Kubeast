import { useMemo } from 'react'

import type { RowEnv } from './common'
import type { LinkAccess } from './dataLinks'
import { onSelectedCluster } from '../exploreTarget'
import { useModulesOn } from '@/modules/useModulesOn'
import { usePermission } from '@/hooks/usePermission'
import { useCluster } from '@/contexts/ClusterContext'
import { NO_ITEMS, valueItemsOf, type ItemsFor } from './valueItems'

/** The items for a panel's rows: the grants are read once for the panel, and the returned function gives each row's items. Call it only where the dashboard gave the panel its environment (WithValueLinks): it reads the modules and grants. */
export function useValueLinks(rowEnv: RowEnv | undefined, cluster: string): ItemsFor {
  const modules = useModulesOn()
  const { has, namespacesOn, permissions } = usePermission()
  const { currentCluster } = useCluster()
  const sameCluster = onSelectedCluster(cluster, currentCluster)
  // one function while its inputs stand, so a panel's per-series items are not worked out again at each cursor move
  return useMemo<ItemsFor>(() => {
    const access: LinkAccess = { modules, has, grant: namespacesOn }
    return (row, labels, links) => {
      if (!rowEnv || !cluster) return NO_ITEMS
      return valueItemsOf({ row, labels, links, write: rowEnv.write, writeAddress: rowEnv.writeAddress, cluster, sameCluster, access, severalClusters: rowEnv.severalClusters, filter: rowEnv.filter, variableTargets: rowEnv.variableTargets, choose: rowEnv.choose, nav: rowEnv.nav, askAbout: rowEnv.askAbout })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- has and namespacesOn are new each render and read only `permissions` and the `me` that moves it; modules is its two fields
  }, [rowEnv, cluster, sameCluster, modules.names, modules.known, permissions, currentCluster])
}
