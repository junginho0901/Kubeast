import { useTranslation } from 'react-i18next'
import { Search } from 'lucide-react'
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
    <div className="grid grid-cols-1 xl:grid-cols-3 gap-3 shrink-0">
      <div className="xl:col-span-2">
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-400" />
          <input
            type="text"
            placeholder={t('helmReleases.searchPlaceholder')}
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            className="h-12 w-full pl-10 pr-4 bg-slate-700 border border-control rounded-lg text-sm text-ink placeholder-slate-400 focus:outline-hidden focus:ring-2 focus:ring-primary-500 focus:border-transparent"
          />
        </div>
      </div>
      <NamespacePicker
        namespaces={namespaces.map((name) => ({ name }))}
        selected={selectedNamespaces}
        onChange={onNamespaceChange}
        allLabel={t('helmReleases.allNamespaces')}
        heightClass="h-12"
        testId="helm-namespace"
      />
    </div>
  )
}
