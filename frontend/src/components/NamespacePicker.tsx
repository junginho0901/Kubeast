import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { CheckCircle, ChevronDown } from 'lucide-react'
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
export function NamespacePicker({ namespaces, selected, onChange, allLabel, heightClass = 'h-10', testId }: Props) {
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
        className={`${heightClass} w-full px-3 bg-slate-700 border border-control rounded-lg text-sm text-ink focus:outline-hidden focus:ring-2 focus:ring-primary-500 focus:border-transparent flex items-center justify-between gap-2`}
      >
        <span className="text-sm font-medium truncate min-w-0">{label}</span>
        <ChevronDown className={`w-4 h-4 shrink-0 text-slate-400 transition-transform motion-reduce:transition-none ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div className="absolute top-full left-0 mt-2 w-full bg-slate-700 border border-slate-600 rounded-lg shadow-xl z-100 max-h-[240px] overflow-y-auto">
          <button
            type="button"
            data-testid={testId ? `${testId}-opt-all` : undefined}
            onClick={() => {
              onChange([])
              setOpen(false)
            }}
            className="w-full px-4 py-2.5 text-left text-sm text-ink hover:bg-slate-600 transition-colors flex items-center gap-2 first:rounded-t-lg"
          >
            {selected.length === 0 && <CheckCircle className="w-4 h-4 text-primary-400 shrink-0" />}
            <span className={selected.length === 0 ? 'font-medium break-all' : 'break-all'}>{allLabel}</span>
          </button>
          {(namespaces || []).map((ns) => {
            const on = selected.includes(ns.name)
            return (
              <div key={ns.name} className="flex items-center hover:bg-slate-600 transition-colors">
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
                  className="flex-1 min-w-0 px-3 py-2.5 text-left text-sm text-ink flex items-center gap-2 last:rounded-b-lg"
                >
                  <span className={on ? 'font-medium break-all' : 'break-all'}>{ns.name}</span>
                </button>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
