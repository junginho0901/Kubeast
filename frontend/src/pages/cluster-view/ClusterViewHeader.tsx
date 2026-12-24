import { useClusterView } from './ClusterViewContext'
import { NamespaceDropdown } from './NamespaceDropdown'
import { PageHead } from '@/components/ui/PageHead'
import { SearchInput } from '@/components/ui/SearchInput'

interface Props {
  namespaces: { name: string }[] | undefined
}

// title / subtitle + 검색 input + NamespaceDropdown.

export function ClusterViewHeader({ namespaces }: Props) {
  const { tr, searchQuery, setSearchQuery } = useClusterView()

  return (
    <PageHead
      className="items-center"
      title={tr('clusterView.title', 'Cluster View')}
      description={tr('clusterView.subtitle', 'Review pod placement across nodes')}
      actions={<>
        <SearchInput
          aria-label={tr('clusterView.searchPlaceholder', 'Search pod name, namespace, node or IP…')}
          placeholder={tr('clusterView.searchPlaceholder', 'Search pod name, namespace, node or IP…')}
          value={searchQuery}
          onValueChange={setSearchQuery}
          className="w-96 max-w-full"
        />
        <NamespaceDropdown namespaces={namespaces} />
      </>}
    />
  )
}
