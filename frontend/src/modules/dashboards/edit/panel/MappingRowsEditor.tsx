import { useTranslation } from 'react-i18next'
import { Plus, Trash2 } from '@/components/ui/icons'

import { ActionButton } from '@/components/ui/ActionButton'
import { IconButton } from '@/components/ui/IconButton'
import { TextField } from '@/components/ui/TextField'

import type { MappingRow } from '../draft'
import { FieldSelect } from '../controls'
import { Field } from '../fields'
import { colourChoices } from './colourChoices'

interface Props {
  rows: MappingRow[]
  onChange: (rows: MappingRow[]) => void
  // the words of a row's problem by its field name (`mappings.<i>.from`), where the editor judges the rows
  problem?: (field: string) => string | undefined
  // the test ids start with this: panel-mapping, panel-mapping-from, panel-mapping-text, panel-mapping-add
  prefix: string
  // the remove button's name for a row (its number from 1); where several lists stand together it names the list too
  removeLabel?: (n: number) => string
}

const KINDS: MappingRow['kind'][] = ['value', 'range', 'null', 'regex', 'nan', 'nullnan', 'true', 'false', 'empty']
const WORDS: Record<MappingRow['kind'], string> = { value: 'mapValue', range: 'mapRange', null: 'mapNull', regex: 'mapRegex', nan: 'mapNaN', nullnan: 'mapNullNaN', true: 'mapTrue', false: 'mapFalse', empty: 'mapEmpty' }

/** The rows of value mappings (a value, a range, a pattern or a special value, each with the text and colour it shows): the panel's own and an override's. */
export default function MappingRowsEditor({ rows, onChange, problem, prefix, removeLabel }: Props) {
  const { t } = useTranslation()
  const set = (i: number, change: Partial<MappingRow>) => onChange(rows.map((m, j) => (j === i ? { ...m, ...change } : m)))
  const tokenOptions = (current: string) => colourChoices(t, current)
  return (
    <div className="flex flex-col gap-2">
      {rows.map((m, i) => (
        <div key={i} className="grid grid-cols-[7rem_1fr_auto] items-end gap-2" data-testid={`${prefix}-mapping`}>
          <Field label={t('dashboards.edit.wb.mapKind')}>
            {(ids) => <FieldSelect size="small" ids={ids} value={m.kind} onChange={(k) => set(i, { kind: k as MappingRow['kind'] })} options={KINDS.map((k) => ({ value: k, label: t(`dashboards.edit.wb.${WORDS[k]}`) }))} />}
          </Field>
          <div className="grid min-w-0 grid-cols-2 gap-2">
            {(m.kind === 'value' || m.kind === 'range' || m.kind === 'regex') && (
              <Field label={m.kind === 'range' ? t('dashboards.edit.wb.mapFrom') : m.kind === 'regex' ? t('dashboards.edit.wb.mapPattern') : t('dashboards.edit.wb.mapValue')} problem={problem?.(`mappings.${i}.from`)} hint={m.kind === 'regex' ? t('dashboards.edit.wb.mapPatternHint') : undefined}>
                {(ids) => <TextField size="small" {...ids} type="text" inputMode={m.kind === 'regex' ? 'text' : 'decimal'} value={m.from} onChange={(e) => set(i, { from: e.target.value })} className="w-full min-w-0" data-testid={`${prefix}-mapping-from`} />}
              </Field>
            )}
            {m.kind === 'range' && (
              <Field label={t('dashboards.edit.wb.mapTo')} problem={problem?.(`mappings.${i}.to`)}>
                {(ids) => <TextField size="small" {...ids} type="text" inputMode="decimal" value={m.to} onChange={(e) => set(i, { to: e.target.value })} className="w-full min-w-0" />}
              </Field>
            )}
            <Field label={t('dashboards.edit.wb.mapText')}>
              {(ids) => <TextField size="small" {...ids} type="text" value={m.text} onChange={(e) => set(i, { text: e.target.value })} className="w-full min-w-0" data-testid={`${prefix}-mapping-text`} />}
            </Field>
            <Field label={t('dashboards.edit.wb.mapColour')}>
              {(ids) => <FieldSelect size="small" ids={ids} value={m.color} onChange={(c) => set(i, { color: c })} options={[{ value: '', label: t('dashboards.edit.wb.mapNoColour') }, ...tokenOptions(m.color)]} />}
            </Field>
          </div>
          <IconButton size="tiny" className="mb-1" aria-label={removeLabel ? removeLabel(i + 1) : t('dashboards.edit.wb.mapRemove', { n: i + 1 })} onClick={() => onChange(rows.filter((_, j) => j !== i))} icon={<Trash2 aria-hidden className="h-3.5 w-3.5" />} />
        </div>
      ))}
      <div>
        <ActionButton size="xsmall" onClick={() => onChange([...rows, { kind: 'value', from: '1', to: '', text: '', color: 'state-ok' }])} data-testid={`${prefix}-mapping-add`}>
          <Plus aria-hidden className="h-3.5 w-3.5" />
          {t('dashboards.edit.wb.mapAdd')}
        </ActionButton>
      </div>
    </div>
  )
}
