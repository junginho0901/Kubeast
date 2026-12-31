import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { NamespaceFilters } from '@/components/NamespaceFilters'
import type { NamespaceSetter } from '@/hooks/useNamespaceParam'

interface LimitRangeFiltersProps {
  searchQuery: string
  onSearchChange: (value: string) => void
  selectedNamespace: string
  onNamespaceChange: NamespaceSetter
  selectedNamespaces?: string[]
  namespaces: { name: string }[] | undefined
  app?: ReactNode
}

export function LimitRangeFilters({ searchQuery, onSearchChange, selectedNamespace, onNamespaceChange, selectedNamespaces, namespaces, app }: LimitRangeFiltersProps) {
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
      searchPlaceholder={t('limitRanges.searchPlaceholder', { defaultValue: 'Search limit ranges by name or namespace…' })}
      allNamespacesLabel={t('limitRanges.allNamespaces', { defaultValue: 'All namespaces' })}
    />
  )
}
