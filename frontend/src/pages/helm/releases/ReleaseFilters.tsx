import { useTranslation } from 'react-i18next'
import { SearchInput } from '@/components/ui/SearchInput'
import { NamespacePicker } from '@/components/NamespacePicker'

interface Props {
  searchQuery: string
  onSearchChange: (q: string) => void
  /** the namespaces chosen; none is every namespace */
  selectedNamespaces: string[]
  onNamespaceChange: (ns: string[]) => void
  namespaces: string[]
}

export default function ReleaseFilters({
  searchQuery,
  onSearchChange,
  selectedNamespaces,
  onNamespaceChange,
  namespaces,
}: Props) {
  const { t } = useTranslation()
  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 shrink-0">
      <div className="lg:col-span-2">
        <SearchInput
          size="small"
          className="w-full"
          placeholder={t('helmReleases.searchPlaceholder')}
          aria-label={t('helmReleases.searchPlaceholder')}
          value={searchQuery}
          onValueChange={onSearchChange}
        />
      </div>
      <NamespacePicker
        namespaces={namespaces.map((name) => ({ name }))}
        selected={selectedNamespaces}
        onChange={onNamespaceChange}
        allLabel={t('helmReleases.allNamespaces')}
        testId="helm-namespace"
      />
    </div>
  )
}
