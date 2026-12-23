import { NamespaceFilters, type NamespaceFiltersProps } from '@/components/NamespaceFilters'

export function IngressFilters(props: NamespaceFiltersProps) {
  return <NamespaceFilters {...props} tall />
}
