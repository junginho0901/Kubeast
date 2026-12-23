import { NamespaceFilters, type NamespaceFiltersProps } from '@/components/NamespaceFilters'

export function EndpointSliceFilters(props: NamespaceFiltersProps) {
  return <NamespaceFilters {...props} tall />
}
