import { Search, X } from 'lucide-react'
import { useClusterView } from './ClusterViewContext'
import { NamespaceDropdown } from './NamespaceDropdown'

interface Props {
  namespaces: { name: string }[] | undefined
}

// title / subtitle + 검색 input + NamespaceDropdown.

export function ClusterViewHeader({ namespaces }: Props) {
  const { tr, searchQuery, setSearchQuery } = useClusterView()

  return (
    <div className="page-head items-center">
      <div>
        <h1 className="text-3xl font-semibold text-ink">{tr('clusterView.title', 'Cluster View')}</h1>
        <p className="mt-1 text-sm text-slate-400">
          {tr('clusterView.subtitle', 'Review pod placement across nodes')}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-0">
          <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 w-4 h-4 text-slate-400" />
          <input
            type="text"
            placeholder={tr('clusterView.searchPlaceholder', 'Search pod name, namespace, node or IP...')}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="field pl-10 pr-10 w-96 max-w-full"
          />
          {searchQuery && (
            <button
              onClick={() => setSearchQuery('')}
              className="btn-icon absolute right-2 top-1/2 -translate-y-1/2 h-7 w-7"
              aria-label={tr('common.clearSearch', 'Clear the search')}
            >
              <X className="w-4 h-4 text-slate-400" />
            </button>
          )}
        </div>
        <NamespaceDropdown namespaces={namespaces} />
      </div>
    </div>
  )
}
