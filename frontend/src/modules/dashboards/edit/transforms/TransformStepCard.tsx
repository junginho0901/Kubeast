import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowDown, ArrowUp, Trash2 } from '@/components/ui/icons'

import { ActionButton } from '@/components/ui/ActionButton'
import { Card } from '@/components/ui/Card'
import { IconButton } from '@/components/ui/IconButton'
import { LinkButton } from '@/components/ui/LinkButton'
import { Textarea } from '@/components/ui/TextField'

import type { TransformRun } from '../../transforms'
import { fieldName, type Table } from '../../transforms/types'
import { FieldSelect, Toggle } from '../controls'
import type { TransformRow } from '../draft'
import { useSettledText } from './useSettledText'
import { visibleFields } from '../../transforms/nested'
import StepTables from './StepTables'
import { FieldLookupForm, SpatialForm } from './PlaceForms'
import { CalculateFieldForm, ConfigFromDataForm, FilterByValueForm, HeatmapForm, MergeForm, OrganizeForm, ReduceForm, SortByForm, type FormProps } from './TransformForms'
import { appliesTo, hasForm as idHasForm, nameOfTransform, notRunReason, optionsOf, stepIO, withAppliesTo } from './transformEdit'

const FORMS: Record<string, (p: FormProps) => React.ReactNode> = {
  reduce: ReduceForm, organize: OrganizeForm, merge: MergeForm, calculateField: CalculateFieldForm, filterByValue: FilterByValueForm, sortBy: SortByForm,
  heatmap: HeatmapForm, configFromData: ConfigFromDataForm, fieldLookup: FieldLookupForm, spatial: SpatialForm,
}

/** The options as JSON text, written to the form 300 ms after the typing stops so a key does not run the steps again. */
function JsonBox({ value, invalid, label, onCommit }: { value: string; invalid: boolean; label: string; onCommit: (text: string) => void }) {
  const { text, setText, flush } = useSettledText(value, onCommit)
  return <Textarea size="small" mono rows={6} spellCheck={false} aria-label={label} invalid={invalid} value={text} onChange={(e) => setText(e.target.value)} onBlur={flush} className="w-full min-w-0" data-testid="xform-options-json" />
}

interface Props {
  row: TransformRow
  at: number
  count: number
  run: TransformRun | null
  // the tables this step is given (names for the forms' pickers)
  input: Table[]
  refIds: string[]
  problem?: string
  changed?: boolean
  onChange: (row: TransformRow) => void
  onMove: (by: -1 | 1) => void
  onRemove: () => void
  // the AI's explanation of this step; none when the AI is not there
  onExplain?: () => void
  busy?: boolean
}

export default function TransformStepCard({ row, at, count, run, input, refIds, problem, changed, onChange, onMove, onRemove, onExplain, busy }: Props) {
  const { t } = useTranslation()
  const hasForm = idHasForm(row.id)
  const valid = optionsOf(row) !== null
  const [json, setJson] = useState(!hasForm)
  const [io, setIo] = useState(false)
  const step = run?.steps.find((s) => s.at === at)
  // a place step that was not run says why; while a place table is on the way nothing is said
  const why = run?.why?.find((w) => w.at === at)
  const reason = why ? t(`dashboards.edit.xform.why.${why.reason}`, { detail: why.detail, interpolation: { escapeValue: false } }) : t(`dashboards.edit.xform.reason.${notRunReason(row)}`)
  const status = !run || run.waiting ? '' : step ? t('dashboards.edit.xform.rows', { from: step.rowsIn, to: step.rowsOut }) : t('dashboards.edit.xform.notRun', { reason })
  const applied = appliesTo(row)
  const names = [...new Set(input.flatMap((x) => visibleFields(x).map(fieldName)))]
  const choices = [{ value: '', label: t('dashboards.edit.xform.all') }, ...refIds.map((r) => ({ value: r, label: r })), ...(applied && !refIds.includes(applied) ? [{ value: applied, label: applied }] : [])]
  const Form = FORMS[row.id]
  const pair = io ? stepIO(run, at) : null
  return (
    <Card padding="sm" className="flex flex-col gap-2" data-testid="xform-step" data-ai-changed={changed ? 'true' : undefined}>
      <div className="flex flex-wrap items-center gap-2">
        <h4 className={`min-w-0 text-label-title ${row.disabled ? 'text-fg-neutral-muted' : 'text-fg-neutral'}`} data-testid="xform-step-name">{at + 1}. {nameOfTransform(row.id)}</h4>
        {status && <span className="text-xs text-fg-neutral-muted" data-testid="xform-step-status">{status}</span>}
        {step?.capped && <span className="text-xs text-fg-neutral-muted" data-testid="xform-step-capped">{t('dashboards.edit.xform.smoothCap', step.capped)}</span>}
        {step?.outside && <span className="text-xs text-fg-neutral-muted" data-testid="xform-step-outside">{t('dashboards.edit.xform.outside', { rows: step.outside.rows, total: step.outside.total, codes: step.outside.codes.join(', '), interpolation: { escapeValue: false } })}</span>}
        {step?.unused && <span className="text-xs text-fg-neutral-muted" data-testid="xform-step-unused">{t('dashboards.edit.xform.unused', { keys: step.unused.join(', '), interpolation: { escapeValue: false } })}</span>}
        <span className="flex-1" />
        <FieldSelect size="xsmall" value={applied} onChange={(v) => onChange(withAppliesTo(row, v))} ariaLabel={t('dashboards.edit.xform.applyTo')} testId="xform-apply-to" options={choices} />
        <Toggle on={row.disabled} onChange={(on) => onChange({ ...row, disabled: on })} testId="xform-off">{t('dashboards.edit.xform.off')}</Toggle>
        <ActionButton size="xsmall" pressed={io} onClick={() => setIo((v) => !v)} data-testid="xform-before-after-toggle">{t('dashboards.edit.xform.beforeAfter')}</ActionButton>
        {onExplain && step && <ActionButton size="xsmall" loading={busy} onClick={() => !busy && onExplain()} data-testid="xform-explain">{t('dashboards.edit.xform.explain')}</ActionButton>}
        {at > 0 && <IconButton size="tiny" aria-label={t('dashboards.edit.xform.moveUp')} onClick={() => onMove(-1)} icon={<ArrowUp aria-hidden className="h-4 w-4" />} />}
        {at < count - 1 && <IconButton size="tiny" aria-label={t('dashboards.edit.xform.moveDown')} onClick={() => onMove(1)} icon={<ArrowDown aria-hidden className="h-4 w-4" />} />}
        <IconButton size="tiny" aria-label={t('dashboards.edit.xform.delete')} onClick={onRemove} data-testid="xform-delete" icon={<Trash2 aria-hidden className="h-4 w-4" />} />
      </div>
      {hasForm && !json && valid && Form ? <Form row={row} onChange={onChange} fields={names} input={input} refIds={refIds} /> : (
        <JsonBox value={row.options} invalid={!valid} label={t('dashboards.edit.xform.options')} onCommit={(options) => onChange({ ...row, options })} />
      )}
      {problem && <p className="text-xs text-fg-critical" data-testid="field-problem">{problem}</p>}
      {hasForm && valid && <LinkButton size="xs" className="self-start underline" onClick={() => setJson((v) => !v)} data-testid="xform-edit-json">{json ? t('dashboards.edit.xform.editAsForm') : t('dashboards.edit.xform.editAsJson')}</LinkButton>}
      {io && (pair ? <StepTables before={pair.before} after={pair.after} /> : <p className="text-xs text-fg-neutral-muted" data-testid="xform-io-none">{t('dashboards.edit.xform.ioNone')}</p>)}
    </Card>
  )
}
