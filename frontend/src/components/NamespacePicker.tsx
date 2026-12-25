import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Check } from '@/components/ui/icons'
import { FieldButton } from '@/components/ui/FieldButton'
import type { FieldSize } from '@/components/ui/fieldSize'
import { useDismiss } from '@/hooks/useDismiss'
import { MAX_NAMESPACES } from '@/hooks/useNamespaceParam'
import { Checkbox } from '@/components/ui/Checkbox'
import { PickerPanel, PickerRow } from '@/components/ui/PickerList'
import { useListPlace } from '@/components/ui/anchored'

interface Props {
  namespaces: { name: string }[] | undefined
  /** The names chosen; none is every namespace. */
  selected: string[]
  onChange: (next: string[]) => void
  allLabel: string
  /** The size of the button, as the screen's search box has it. */
  size?: FieldSize
  /** data-testid of the button; the options are `<testId>-opt-all` and `<testId>-opt-<name>` */
  testId?: string
}

/**
 * The namespace choice of a list screen: a name pressed is that one alone (the list closes), the box before it adds or
 * takes it off (the list stays), All namespaces clears. At most 20 at once.
 */
export function NamespacePicker({ namespaces, selected, onChange, allLabel, size = 'small', testId }: Props) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useDismiss(open, ref, setOpen)
  const list = useRef<HTMLDivElement>(null)
  const placed = useListPlace(open, ref, list, false, namespaces?.length ?? 0)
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
      <FieldButton
        size={size}
        onClick={() => setOpen((v) => !v)}
        open={open}
        data-testid={testId}
        title={selected.length > 1 ? selected.join(', ') : undefined}
        value={label}
      />
      {open && (
        <PickerPanel ref={list} style={placed.maxHeight ? { maxHeight: placed.maxHeight } : undefined} className={`absolute ${placed.side === 'up' ? 'bottom-full mb-2' : 'top-full mt-2'} left-0 w-full z-100 max-h-[240px] overflow-y-auto`}>
          <PickerRow
            data-testid={testId ? `${testId}-opt-all` : undefined}
            onClick={() => {
              onChange([])
              setOpen(false)
            }}
          >
            <span className={selected.length === 0 ? 'font-bold break-all' : 'font-normal break-all'}>{allLabel}</span>
            {selected.length === 0 && <Check className="ml-auto h-4 w-4 shrink-0 text-fg-brand" />}
          </PickerRow>
          {(namespaces || []).map((ns) => {
            const on = selected.includes(ns.name)
            return (
              <div key={ns.name} className="flex items-center rounded-lg hover:bg-bg-neutral-weak/50">
                <Checkbox
                  checked={on}
                  disabled={!on && full}
                  onCheckedChange={() => toggle(ns.name)}
                  aria-label={ns.name}
                  title={!on && full ? t('bulk.max', { defaultValue: 'Up to {{max}} at a time', max: MAX_NAMESPACES }) : undefined}
                  className="ml-3 shrink-0"
                />
                <PickerRow
                  data-testid={testId ? `${testId}-opt-${ns.name}` : undefined}
                  onClick={() => {
                    onChange([ns.name])
                    setOpen(false)
                  }}
                  className="flex-1 min-w-0"
                >
                  <span className={on ? 'font-bold break-all' : 'font-normal break-all'}>{ns.name}</span>
                </PickerRow>
              </div>
            )
          })}
        </PickerPanel>
      )}
    </div>
  )
}
