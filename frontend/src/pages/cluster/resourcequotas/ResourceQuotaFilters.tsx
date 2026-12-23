import { useTranslation } from 'react-i18next'
import { NamespaceFilters } from '@/components/NamespaceFilters'
import type { NamespaceSetter } from '@/hooks/useNamespaceParam'

interface ResourceQuotaFiltersProps {
  searchQuery: string
  onSearchChange: (value: string) => void
  selectedNamespace: string
  onNamespaceChange: NamespaceSetter
  selectedNamespaces?: string[]
  namespaces: { name: string }[] | undefined
}

export function ResourceQuotaFilters({ searchQuery, onSearchChange, selectedNamespace, onNamespaceChange, selectedNamespaces, namespaces }: ResourceQuotaFiltersProps) {
  const { t } = useTranslation()
  return (
    <NamespaceFilters
      searchQuery={searchQuery}
      setSearchQuery={onSearchChange}
      selectedNamespace={selectedNamespace}
      setSelectedNamespace={onNamespaceChange}
      selectedNamespaces={selectedNamespaces}
      namespaces={namespaces}
      searchPlaceholder={t('resourceQuotas.searchPlaceholder', { defaultValue: 'Search resource quotas by name or namespace...' })}
      allNamespacesLabel={t('resourceQuotas.allNamespaces', { defaultValue: 'All namespaces' })}
    />
  )
}
