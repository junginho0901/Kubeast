import { NamespaceFilters, type NamespaceFiltersProps } from '@/components/NamespaceFilters'

export function NetworkPolicyFilters(props: NamespaceFiltersProps) {
  return <NamespaceFilters {...props} tall />
}
