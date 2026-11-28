import { CheckCircle, ChevronDown } from 'lucide-react'
import { useClusterView } from './ClusterViewContext'

interface Props {
  namespaces: { name: string }[] | undefined
}

// 네임스페이스 커스텀 드롭다운. 외부 클릭 close 는 useClusterEffects 가 처리.

export function NamespaceDropdown({ namespaces }: Props) {
  const {
    tr,
    selectedNamespace, setSelectedNamespace,
    isNamespaceDropdownOpen, setIsNamespaceDropdownOpen,
    namespaceDropdownRef,
  } = useClusterView()

  return (
    <div className="relative" ref={namespaceDropdownRef}>
      <button
        onClick={() => setIsNamespaceDropdownOpen(!isNamespaceDropdownOpen)}
        aria-expanded={isNamespaceDropdownOpen}
        className="h-10 px-4 bg-slate-800 hover:bg-slate-700 text-ink rounded-lg border border-control focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-400 focus:border-primary-500 transition-colors flex items-center gap-2 w-[220px] max-w-full justify-between"
      >
        <span className="text-sm font-medium truncate min-w-0">
          {selectedNamespace === 'all'
            ? tr('clusterView.allNamespaces', 'All namespaces')
            : selectedNamespace}
        </span>
        <ChevronDown
          className={`w-4 h-4 text-slate-400 transition-transform motion-reduce:transition-none ${
            isNamespaceDropdownOpen ? 'rotate-180' : ''
          }`}
        />
      </button>

      {isNamespaceDropdownOpen && (
        <div className="absolute top-full left-0 mt-2 w-full bg-slate-700 border border-slate-600 rounded-lg shadow-xl z-50 max-h-[400px] overflow-y-auto">
          <button
            onClick={() => {
              setSelectedNamespace('all')
              setIsNamespaceDropdownOpen(false)
            }}
            className="w-full px-4 py-2.5 text-left text-sm text-ink hover:bg-slate-600 transition-colors flex items-center gap-2 first:rounded-t-lg"
          >
            {selectedNamespace === 'all' && (
              <CheckCircle className="w-4 h-4 text-primary-400 shrink-0" />
            )}
            <span className={selectedNamespace === 'all' ? 'font-medium break-all' : 'break-all'}>
              {tr('clusterView.allNamespaces', 'All namespaces')}
            </span>
          </button>
          {Array.isArray(namespaces) && namespaces.map((ns) => (
            <button
              key={ns.name}
              onClick={() => {
                setSelectedNamespace(ns.name)
                setIsNamespaceDropdownOpen(false)
              }}
              className="w-full px-4 py-2.5 text-left text-sm text-ink hover:bg-slate-600 transition-colors flex items-center gap-2 last:rounded-b-lg"
            >
              {selectedNamespace === ns.name && (
                <CheckCircle className="w-4 h-4 text-primary-400 shrink-0" />
              )}
              <span className={selectedNamespace === ns.name ? 'font-medium break-all' : 'break-all'}>
                {ns.name}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
