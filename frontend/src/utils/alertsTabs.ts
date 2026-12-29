// The tabs the Alerts screen has for a person. The menu's Alerts line (with it the Go to window) and the dashboard's key
// to Alerts are there exactly when there is one. Worked out from what the page already holds: no read of its own.

import { NOTIFY_PERMISSION } from '@/components/alertEngine/model'
import { engineTabs } from '@/components/alertEngine/tabs'
import type { ClusterFeatures } from '@/services/api'
import { aiEnabled, alertInvestigationEnabled, alertStoreEnabledFor } from '@/utils/features'

export function alertsTabs({ features, clusterId, has, clusterNamespaces, moduleTabs }: {
  features: ClusterFeatures | null | undefined
  clusterId: string
  has: (permission: string) => boolean
  clusterNamespaces: readonly string[] | null | undefined
  // how many tabs the modules on add to the screen (alertScreenTabs)
  moduleTabs: number
}) {
  // Alerts cover the whole cluster: a grant limited to namespaces reads none of them.
  const whole = !clusterNamespaces?.length
  const reads = whole && has('resource.pod.read')
  const mode = features?.alerting?.mode
  const tabs = {
    inbox: reads && aiEnabled(features) && alertInvestigationEnabled(features),
    // Silences and Routing
    store: reads && alertStoreEnabledFor(features, clusterId),
    receivers: reads && mode === 'b',
    // the Rules tab asks the whole cluster; its editing screen (mode b) its pods too
    modules: moduleTabs > 0 && (mode === 'b' ? reads : whole),
    // the engine's contact points and policy are the install's: admin.alerting.manage, with or without the cluster's pods
    engine: mode === 'c' ? engineTabs({ reads, manages: has(NOTIFY_PERMISSION) }) : [],
  }
  return { ...tabs, any: tabs.inbox || tabs.store || tabs.receivers || tabs.modules || tabs.engine.length > 0 }
}
