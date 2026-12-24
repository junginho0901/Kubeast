import type { BulkHelpers } from '@/components/bulk/BulkActionDialog'
import { drawerResourceType } from '@/components/resource-detail/crDetail'
import { detectArgoApp, type ArgoConfig } from '@/components/resource-detail/gitops'
import { systemObject } from '@/components/resource-detail/systemObject'
import { parseReplicas, scalingHpa } from '@/components/resource-detail/workload-actions/workloadActions'

/** What the shared bulk window reads of the console's resource code; the list screens (the console) give it. */
export const bulkHelpers: BulkHelpers = {
  resourceType: drawerResourceType,
  argoApp: (object, kind, cfg) => detectArgoApp(object, kind, cfg as ArgoConfig)?.app ?? null,
  isSystem: (kind, namespace, name) => systemObject(kind, namespace, name).reasons.length > 0,
  parseReplicas,
  scalingHpa,
}
