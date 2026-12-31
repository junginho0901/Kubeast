import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { NamespaceFilters } from '@/components/NamespaceFilters'
import type { NamespaceSetter } from '@/hooks/useNamespaceParam'

interface LeaseFiltersProps {
  searchQuery: string
  onSearchChange: (value: string) => void
  selectedNamespace: string
  onNamespaceChange: NamespaceSetter
  selectedNamespaces?: string[]
  namespaces: { name: string }[] | undefined
  app?: ReactNode
}

export function LeaseFilters({ searchQuery, onSearchChange, selectedNamespace, onNamespaceChange, selectedNamespaces, namespaces, app }: LeaseFiltersProps) {
  const { t } = useTranslation()
  return (
    <NamespaceFilters
      searchQuery={searchQuery}
      setSearchQuery={onSearchChange}
      selectedNamespace={selectedNamespace}
      setSelectedNamespace={onNamespaceChange}
      selectedNamespaces={selectedNamespaces}
      namespaces={namespaces}
      app={app}
      searchPlaceholder={t('leases.searchPlaceholder', { defaultValue: 'Search leases by name, namespace or holder…' })}
      allNamespacesLabel={t('leases.allNamespaces', { defaultValue: 'All namespaces' })}
    />
  )
}
