import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ActionButton } from '@/components/ui/ActionButton'

import SearchPicker from '../SearchPicker'
import type { PickerItem } from '../pickerList'
import { isOwnUnit, openedGroup, unitRows } from './pickerRows'
import { unitInfo, type UnitSuggestion } from './units'
import { formatValue } from '@/utils/valueFormat'
import { formattedText } from '../../format'

interface Props {
  // the panel's unit; empty = none chosen, which shows the automatic one
  value: string
  onChange: (unit: string) => void
  // the unit the query suggests: shown as "Auto: …" in the empty field and first in the list
  auto?: UnitSuggestion | null
  disabled?: boolean
  testId?: string
  // the units the dashboard's panels already write
  used?: readonly string[]
}

// an example of a unit written by hand: a date for a date format, a plain number for the rest
const ownExample = (unit: string) => formattedText(formatValue(unit.startsWith('time:') ? 1_735_372_800_000 : 1234.5, unit))

// The unit of a panel by group with a search, in place of a text box that wants Grafana's unit ID. A blank field
// shows the unit the metric's name suggests as dimmed words; picking it sets the unit, leaving it blank sets none.
export default function UnitPicker({ value, onChange, auto, disabled, testId = 'unit-picker', used = [] }: Props) {
  const { t } = useTranslation()
  const autoInfo = auto ? unitInfo(auto.unit) : undefined
  const [query, setQuery] = useState('')
  const [group, setGroup] = useState('')
  const items: PickerItem[] = unitRows({ query, group, auto: auto?.unit, reason: auto ? t(`dashboards.unit.reason.${auto.reason}`) : '', used, back: t('dashboards.unit.back') })
  const placeholder = autoInfo ? t('dashboards.unit.auto', { unit: autoInfo.label }) : t('dashboards.unit.none')
  return (
    <div className="flex items-center gap-2">
      <SearchPicker
        items={items}
        value={value}
        onPick={(picked) => {
          const opened = openedGroup(picked)
          if (opened === null) onChange(picked)
          else setGroup(opened)
        }}
        keeps={(picked) => openedGroup(picked) !== null}
        remote
        onSearch={setQuery}
        onOpen={() => setGroup('')}
        custom={(text) => (isOwnUnit(text) ? { value: text, label: text, code: t('dashboards.unit.custom'), aside: ownExample(text) } : null)}
        placeholder={placeholder}
        searchPlaceholder={t('dashboards.unit.search')}
        ariaLabel={t('dashboards.unit.label')}
        groupLabel={(g) => (g === 'auto' || g === 'used' || g === 'all' ? t(`dashboards.unit.group.${g}`) : g)}
        emptyText={t('dashboards.unit.empty')}
        closedLabel={(v) => unitInfo(v)?.label ?? v}
        disabled={disabled}
        testId={testId}
        className="min-w-48 flex-1"
      />
      {value && (
        <ActionButton size="small" onClick={() => onChange('')} data-testid={`${testId}-clear`}>
          {t('dashboards.unit.clear')}
        </ActionButton>
      )}
    </div>
  )
}
