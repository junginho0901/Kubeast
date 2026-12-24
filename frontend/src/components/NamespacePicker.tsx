import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, Check } from 'lucide-react'
import { useDismiss } from '@/hooks/useDismiss'
import { MAX_NAMESPACES } from '@/hooks/useNamespaceParam'

interface Props {
  namespaces: { name: string }[] | undefined
  /** The names chosen; none is every namespace. */
  selected: string[]
  onChange: (next: string[]) => void
  allLabel: string
  /** The height class of the button, as the screen's search box has it. */
  heightClass?: string
  /** data-testid of the button; the options are `<testId>-opt-all` and `<testId>-opt-<name>` */
  testId?: string
}

/**
 * The namespace choice of a list screen: a name pressed is that one alone (the list closes), the box before it adds or
 * takes it off (the list stays), All namespaces clears. At most 20 at once.
 */
export function NamespacePicker({ namespaces, selected, onChange, allLabel, heightClass = 'h-9', testId }: Props) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useDismiss(open, ref, setOpen)
  const full = selected.length >= MAX_NAMESPACES
  const label = selected.length === 0
    ? allLabel
    : selected.length === 1
      ? selected[0]
      : t('ns.several', { defaultValue: '{{count}} namespaces', count: selected.length })
  const toggle = (name: string) => {
    onChange(selected.includes(name) ? selected.filter((n) => n !== name) : [...selected, name])
  }
  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        data-testid={testId}
        title={selected.length > 1 ? selected.join(', ') : undefined}
        className={`${heightClass} field w-full flex items-center justify-between gap-2`}
      >
        <span className="text-sm font-medium truncate min-w-0">{label}</span>
        <ChevronDown className={`w-4 h-4 shrink-0 text-slate-400 transition-transform motion-reduce:transition-none ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div className="absolute top-full left-0 mt-2 w-full menu z-100 max-h-[240px] overflow-y-auto">
          <button
            type="button"
            data-testid={testId ? `${testId}-opt-all` : undefined}
            onClick={() => {
              onChange([])
              setOpen(false)
            }}
            className="menu-item"
          >
            <span className={selected.length === 0 ? 'font-bold break-all' : 'font-normal break-all'}>{allLabel}</span>
            {selected.length === 0 && <Check className="ml-auto h-4 w-4 shrink-0 text-primary-400" />}
          </button>
          {(namespaces || []).map((ns) => {
            const on = selected.includes(ns.name)
            return (
              <div key={ns.name} className="flex items-center rounded-lg hover:bg-slate-700/50">
                <input
                  type="checkbox"
                  checked={on}
                  disabled={!on && full}
                  onChange={() => toggle(ns.name)}
                  aria-label={ns.name}
                  title={!on && full ? t('bulk.max', { defaultValue: 'Up to {{max}} at a time', max: MAX_NAMESPACES }) : undefined}
                  className="ml-3 shrink-0"
                />
                <button
                  type="button"
                  data-testid={testId ? `${testId}-opt-${ns.name}` : undefined}
                  onClick={() => {
                    onChange([ns.name])
                    setOpen(false)
                  }}
                  className="menu-item flex-1 min-w-0"
                >
                  <span className={on ? 'font-bold break-all' : 'font-normal break-all'}>{ns.name}</span>
                </button>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
