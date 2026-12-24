import { useRef } from 'react'
import { useClusterView } from './ClusterViewContext'
import { FieldButton } from '@/components/ui/FieldButton'
import { Menu, MenuItem } from '@/components/ui/Menu'

interface Props {
  namespaces: { name: string }[] | undefined
}

// The namespace picker: a field that opens a menu of the namespaces.

export function NamespaceDropdown({ namespaces }: Props) {
  const {
    tr,
    selectedNamespace, setSelectedNamespace,
    isNamespaceDropdownOpen, setIsNamespaceDropdownOpen,
  } = useClusterView()
  const buttonRef = useRef<HTMLButtonElement>(null)
  const allLabel = tr('clusterView.allNamespaces', 'All namespaces')
  const names = ['all', ...(Array.isArray(namespaces) ? namespaces.map((ns) => ns.name) : [])]

  return (
    <div className="w-[220px] max-w-full">
      <FieldButton
        ref={buttonRef}
        open={isNamespaceDropdownOpen}
        onClick={() => setIsNamespaceDropdownOpen(!isNamespaceDropdownOpen)}
        value={selectedNamespace === 'all' ? allLabel : selectedNamespace}
      />
      {isNamespaceDropdownOpen && (
        <Menu aria-label={allLabel} anchorRef={buttonRef} onClose={() => setIsNamespaceDropdownOpen(false)} className="w-[220px]">
          {names.map((name) => (
            <MenuItem key={name} checked={selectedNamespace === name} onSelect={() => setSelectedNamespace(name)}>
              {name === 'all' ? allLabel : name}
            </MenuItem>
          ))}
        </Menu>
      )}
    </div>
  )
}
