import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'

import { ActionButton } from '@/components/ui/ActionButton'

import SearchPicker from '../SearchPicker'
import type { PickerItem } from '../pickerList'
import { UNITS, unitExample, unitInfo, type UnitSuggestion } from './units'

interface Props {
  // the panel's unit; empty = none chosen, which shows the automatic one
  value: string
  onChange: (unit: string) => void
  // the unit the query suggests: shown as "Auto: …" in the empty field and first in the list
  auto?: UnitSuggestion | null
  disabled?: boolean
  testId?: string
}

// The unit of a panel by category with a search, in place of a text box that wants Grafana's unit ID. A blank field
// shows the unit the metric's name suggests as dimmed words; picking it sets the unit, leaving it blank sets none.
export default function UnitPicker({ value, onChange, auto, disabled, testId = 'unit-picker' }: Props) {
  const { t } = useTranslation()
  const autoInfo = auto ? unitInfo(auto.unit) : undefined
  const items = useMemo<PickerItem[]>(() => {
    const base = UNITS.map((u): PickerItem => ({ value: u.id, label: u.label, hint: unitExample(u), group: u.category }))
    if (!autoInfo || !auto) return base
    const recommended: PickerItem = { value: autoInfo.id, label: autoInfo.label, hint: unitExample(autoInfo), detail: t(`dashboards.unit.reason.${auto.reason}`), group: 'auto', recommended: true }
    return [recommended, ...base]
  }, [autoInfo, auto, t])

  const placeholder = autoInfo ? t('dashboards.unit.auto', { unit: autoInfo.label }) : t('dashboards.unit.none')
  return (
    <div className="flex items-center gap-2">
      <SearchPicker
        items={items}
        value={value}
        onPick={onChange}
        placeholder={placeholder}
        searchPlaceholder={t('dashboards.unit.search')}
        ariaLabel={t('dashboards.unit.label')}
        groupLabel={(g) => t(`dashboards.unit.group.${g}`)}
        emptyText={t('dashboards.unit.empty')}
        closedLabel={(v) => v}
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
