import { useQueryClient } from '@tanstack/react-query'
import { useClusterFeatures } from '@/hooks/usePrometheusQuery'
import type { ClusterFeatures } from '@/services/api'

const NONE: readonly string[] = []

// names: the modules the chart turns on (modules.<name>.enabled), as /cluster/features names them. known: that list is
// an answer, so a module it leaves out is off; before it, a module's own address waits instead of reading as unknown.
// error: the list could not be read and none is held, so no module is known to be off; retry reads it again.
export type ModulesOn = { names: readonly string[]; known: boolean; error?: unknown; retry?: () => void }

// The list is the install's, not a cluster's: while the selected cluster's answer is not in (another cluster was just
// chosen), the answer of a cluster asked before stands. A server of an earlier release, which names no modules, leaves
// console alone.
export function useModulesOn(): ModulesOn {
  const features = useClusterFeatures()
  const queryClient = useQueryClient()
  if (features.data && !features.isPlaceholderData) return { names: features.data.modules?.enabled ?? NONE, known: true }
  const before = queryClient.getQueriesData<ClusterFeatures>({ queryKey: ['cluster-features'] }).find(([, data]) => data)?.[1]
  if (before) return { names: before.modules?.enabled ?? NONE, known: true }
  if (features.isError) return { names: NONE, known: false, error: features.error, retry: () => void features.refetch() }
  return { names: NONE, known: false }
}
