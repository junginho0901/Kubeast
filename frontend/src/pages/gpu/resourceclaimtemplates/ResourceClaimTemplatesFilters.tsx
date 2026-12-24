import { NamespaceFilters, type NamespaceFiltersProps } from '@/components/NamespaceFilters'

export function ResourceClaimTemplatesFilters(props: NamespaceFiltersProps) {
  return <NamespaceFilters {...props} tall />
}
