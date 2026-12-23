import type { ClusterPatch } from '@/services/api/clusters'

export type SavedGroup = 'name' | 'kubeconfig' | 'prometheus' | 'logSearch' | 'traceStore' | 'labelNames' | 'mark'

export function savedGroups(patch: ClusterPatch): SavedGroup[] {
  const groups = new Set<SavedGroup>()
  for (const key of Object.keys(patch)) {
    if (key === 'display_name') groups.add('name')
    else if (key === 'kubeconfig') groups.add('kubeconfig')
    else if (key.startsWith('prometheus_')) groups.add('prometheus')
    else if (key.startsWith('log_search_')) groups.add('logSearch')
    else if (key.startsWith('trace_store_')) groups.add('traceStore')
    else if (key === 'label_names') groups.add('labelNames')
    else if (key === 'display_mark') groups.add('mark')
  }
  return [...groups]
}
