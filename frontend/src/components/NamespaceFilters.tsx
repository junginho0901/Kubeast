import { NamespacePicker } from '@/components/NamespacePicker'
import { SearchInput } from '@/components/ui/SearchInput'
import type { NamespaceSetter } from '@/hooks/useNamespaceParam'

export interface NamespaceFiltersProps {
  searchQuery: string
  setSearchQuery: (value: string) => void
  selectedNamespace: string
  setSelectedNamespace: NamespaceSetter
  /** The namespaces chosen (none = all); the list screens' own picker shows and changes this. */
  selectedNamespaces?: string[]
  namespaces: { name: string }[] | undefined
  searchPlaceholder: string
  allNamespacesLabel: string
}

/** A list screen's search box and its namespace choice (one or several), as the list screens share them. */
export function NamespaceFilters({
  searchQuery,
  setSearchQuery,
  selectedNamespace,
  setSelectedNamespace,
  selectedNamespaces,
  namespaces,
  searchPlaceholder,
  allNamespacesLabel,
}: NamespaceFiltersProps) {
  const chosen = selectedNamespaces ?? (selectedNamespace === 'all' ? [] : [selectedNamespace])
  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 shrink-0">
      <div className="lg:col-span-2">
        <SearchInput
          size="small"
          aria-label={searchPlaceholder}
          placeholder={searchPlaceholder}
          value={searchQuery}
          onValueChange={setSearchQuery}
          className="w-full"
        />
      </div>
      <NamespacePicker
        namespaces={namespaces}
        selected={chosen}
        onChange={(next) => setSelectedNamespace(next)}
        allLabel={allNamespacesLabel}
        size="small"
      />
    </div>
  )
}
