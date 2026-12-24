import { ChevronDown, Check } from 'lucide-react'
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
        className="field flex items-center gap-2 w-[220px] max-w-full justify-between"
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
        <div className="menu absolute top-full left-0 mt-2 w-full z-50 max-h-[400px] overflow-y-auto">
          <button
            onClick={() => {
              setSelectedNamespace('all')
              setIsNamespaceDropdownOpen(false)
            }}
            className="menu-item"
          >
            <span className={selectedNamespace === 'all' ? 'font-bold break-all' : 'font-normal break-all'}>
              {tr('clusterView.allNamespaces', 'All namespaces')}
            </span>
            {selectedNamespace === 'all' && <Check className="ml-auto h-4 w-4 shrink-0 text-primary-400" />}
          </button>
          {Array.isArray(namespaces) && namespaces.map((ns) => (
            <button
              key={ns.name}
              onClick={() => {
                setSelectedNamespace(ns.name)
                setIsNamespaceDropdownOpen(false)
              }}
              className="menu-item"
            >
              <span className={selectedNamespace === ns.name ? 'font-bold break-all' : 'font-normal break-all'}>
                {ns.name}
              </span>
              {selectedNamespace === ns.name && <Check className="ml-auto h-4 w-4 shrink-0 text-primary-400" />}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
