import type { ReactNode } from 'react'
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
  app?: ReactNode
}

export function ResourceQuotaFilters({ searchQuery, onSearchChange, selectedNamespace, onNamespaceChange, selectedNamespaces, namespaces, app }: ResourceQuotaFiltersProps) {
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
      searchPlaceholder={t('resourceQuotas.searchPlaceholder', { defaultValue: 'Search resource quotas by name or namespace…' })}
      allNamespacesLabel={t('resourceQuotas.allNamespaces', { defaultValue: 'All namespaces' })}
    />
  )
}
