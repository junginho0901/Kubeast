import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { FieldButton } from '@/components/ui/FieldButton'
import { PickerPanel, PickerRow } from '@/components/ui/PickerList'
import { SearchInput } from '@/components/ui/SearchInput'
import { useDismiss } from '@/hooks/useDismiss'
import type { AppOption } from '@/utils/appFilter'
import { NOT_READ } from '@/utils/appNames'

export const MAX_SHOWN = 200

interface Props {
  options: AppOption[]
  value: string
  /** the chosen one's words, also when the options do not hold it */
  valueLabel: string
  reading: boolean
  /** why the applications could not be read */
  problem?: string
  open: boolean
  onOpenChange: (open: boolean) => void
  onChange: (value: string) => void
}

/** The application choice of a list screen: a search box and the applications with their source and count. */
export function AppPicker({ options, value, valueLabel, reading, problem, open, onOpenChange, onChange }: Props) {
  const { t } = useTranslation()
  const ref = useRef<HTMLDivElement>(null)
  const [search, setSearch] = useState('')
  const change = (next: boolean) => {
    if (!next) setSearch('')
    onOpenChange(next)
  }
  useDismiss(open, ref, change)
  const q = search.trim().toLowerCase()
  const found = q ? options.filter((o) => o.label.toLowerCase().includes(q)) : options
  const shown = found.slice(0, MAX_SHOWN)
  const all = t('applications.filter.all', 'All applications')
  const name = t('applications.filter.label', 'Application')
  const pick = (next: string) => {
    onChange(next)
    change(false)
  }
  return (
    <div className="relative w-full min-w-0" ref={ref}>
      <FieldButton
        size="small"
        open={open}
        onClick={() => change(!open)}
        data-testid="app-picker"
        aria-label={`${name}: ${value ? valueLabel : all}`}
        value={value ? valueLabel : all}
        title={value ? valueLabel : undefined}
      />
      {open && (
        <PickerPanel role="group" aria-label={name} className="absolute top-full left-0 z-100 mt-2 max-h-[280px] w-full overflow-y-auto">
          <SearchInput size="small" aria-label={t('applications.filter.search', 'Search applications')} placeholder={t('applications.filter.search', 'Search applications')} value={search} onValueChange={setSearch} className="w-full" />
          <PickerRow data-testid="app-picker-all" aria-pressed={!value} onClick={() => pick('')}>
            <span className={value ? 'font-normal' : 'font-bold'}>{all}</span>
          </PickerRow>
          {reading && <p role="status" className="px-4 py-2 text-sm text-fg-neutral-muted">{t('applications.filter.reading', 'Reading applications…')}</p>}
          {problem && <p role="status" data-testid="app-filter-list-failed" className="px-4 py-2 text-sm text-fg-warning-contrast">{problem}</p>}
          {shown.map((o) => (
            <PickerRow key={o.value} data-testid="app-picker-option" data-value={o.value} aria-pressed={o.value === value} onClick={() => pick(o.value)} className="flex-wrap gap-y-0"
              title={o.value === NOT_READ ? t('applications.notReadHelp', 'The application of these objects could not be told: you may not read what owns them, there were too many to read, or the owner was made after this was read.') : [o.label, o.fullHint].filter(Boolean).join(' · ')}>
              <span className={`line-clamp-2 min-w-0 break-all ${o.value === value ? 'font-bold' : 'font-normal'}`}>{o.label}</span>
              <span className="ml-auto shrink-0 pl-2 text-t1 text-fg-neutral-muted">{[o.hint, o.count].filter((x) => x !== '').join(' · ')}</span>
            </PickerRow>
          ))}
          {found.length > shown.length && (
            <p data-testid="app-picker-more" className="px-4 py-2 text-sm text-fg-neutral-muted">{t('applications.filter.more', { defaultValue: '{{shown}} of {{total}} shown. Search to narrow.', shown: shown.length, total: found.length })}</p>
          )}
        </PickerPanel>
      )}
    </div>
  )
}
