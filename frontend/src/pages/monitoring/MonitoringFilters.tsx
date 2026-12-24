import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { FieldButton } from '@/components/ui/FieldButton'
import { Menu, MenuItem } from '@/components/ui/Menu'
import { SearchInput } from '@/components/ui/SearchInput'

// The list search box of both tabs; it narrows the rows by name. className places it: on
// its own line (the default) or in a row of controls.
export function MonitoringSearch({ value, onChange, placeholder, testId, className = 'mb-4' }: { value: string; onChange: (next: string) => void; placeholder: string; testId: string; className?: string }) {
  return (
    <SearchInput size="small"
      value={value}
      onValueChange={onChange}
      aria-label={placeholder}
      placeholder={placeholder}
      data-testid={testId}
      className={`w-full ${className}`}
    />
  )
}

interface NamespaceOption {
  name: string
}

interface NamespaceFilterProps {
  namespaces: NamespaceOption[] | undefined
  value: string
  onChange: (next: string) => void
}

// NamespaceFilter — the namespace dropdown shared by the Pods tab.
// Encapsulates the click-outside / open / value logic so the parent
// only sees value/onChange. It sits in the tab's row of controls at the search box's height and a fixed width; its
// label, no longer drawn above it, is the button's title and the start of its name, before the namespace shown.
export function NamespaceFilter({ namespaces, value, onChange }: NamespaceFilterProps) {
  const { t } = useTranslation()
  const [isOpen, setIsOpen] = useState(false)
  const buttonRef = useRef<HTMLButtonElement>(null)

  const label =
    value === ''
      ? t('monitoring.namespace.placeholder')
      : value === 'all'
        ? t('monitoring.namespace.all')
        : value

  return (
    <div className="w-full md:w-64 shrink-0">
      <FieldButton
        ref={buttonRef}
        size="small"
        open={isOpen}
        onClick={() => setIsOpen(!isOpen)}
        data-testid="monitoring-namespace"
        aria-label={`${t('monitoring.namespace.label')}: ${label}`}
        title={t('monitoring.namespace.label')}
        value={label}
      />
      {isOpen && (
        <Menu
          aria-label={t('monitoring.namespace.label')}
          anchorRef={buttonRef}
          onClose={() => setIsOpen(false)}
          className="w-64 max-h-[200px]"
        >
          <MenuItem checked={value === ''} onSelect={() => onChange('')}>
            {t('monitoring.namespace.placeholder')}
          </MenuItem>
          <MenuItem checked={value === 'all'} onSelect={() => onChange('all')}>
            {t('monitoring.namespace.all')}
          </MenuItem>
          {Array.isArray(namespaces) &&
            namespaces.map((ns) => (
              <MenuItem key={ns.name} testId={`monitoring-namespace-opt-${ns.name}`} checked={value === ns.name} onSelect={() => onChange(ns.name)}>
                {ns.name}
              </MenuItem>
            ))}
        </Menu>
      )}
    </div>
  )
}
