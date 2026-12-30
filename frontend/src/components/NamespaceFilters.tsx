import type { ReactNode } from 'react'

import { ListFilterRow } from '@/components/ListFilterRow'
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
  /** the application choice, on the screens that have one */
  app?: ReactNode
  /** one more control on the search box's row, under it on a narrow screen */
  besideSearch?: ReactNode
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
  app,
  besideSearch,
}: NamespaceFiltersProps) {
  const chosen = selectedNamespaces ?? (selectedNamespace === 'all' ? [] : [selectedNamespace])
  const search = (
    <SearchInput
      size="small"
      aria-label={searchPlaceholder}
      placeholder={searchPlaceholder}
      value={searchQuery}
      onValueChange={setSearchQuery}
      className="w-full"
    />
  )
  return (
    <ListFilterRow
      search={besideSearch ? (
        <div className="flex flex-col gap-3 sm:flex-row">
          <div className="min-w-0 sm:flex-1">{search}</div>
          <div className="min-w-0 sm:w-[158px] sm:shrink-0">{besideSearch}</div>
        </div>
      ) : search}
      namespace={
        <NamespacePicker
          namespaces={namespaces}
          selected={chosen}
          onChange={(next) => setSelectedNamespace(next)}
          allLabel={allNamespacesLabel}
          size="small"
        />
      }
      app={app}
    />
  )
}
