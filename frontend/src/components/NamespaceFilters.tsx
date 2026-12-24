import { Search } from 'lucide-react'
import { NamespacePicker } from '@/components/NamespacePicker'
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
  tall,
}: NamespaceFiltersProps & { tall?: boolean }) {
  const height = tall ? 'h-12' : 'h-9'
  const chosen = selectedNamespaces ?? (selectedNamespace === 'all' ? [] : [selectedNamespace])
  return (
    <div className="grid grid-cols-1 xl:grid-cols-3 gap-3 shrink-0">
      <div className="xl:col-span-2">
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
          <input
            type="text"
            placeholder={searchPlaceholder}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className={`${height} w-full field pl-10 pr-4`}
          />
        </div>
      </div>
      <NamespacePicker
        namespaces={namespaces}
        selected={chosen}
        onChange={(next) => setSelectedNamespace(next)}
        allLabel={allNamespacesLabel}
        heightClass={height}
      />
    </div>
  )
}
