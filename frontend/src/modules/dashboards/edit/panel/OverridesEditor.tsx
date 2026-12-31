import { useTranslation } from 'react-i18next'
import { Plus, Trash2 } from '@/components/ui/icons'
import { ActionButton } from '@/components/ui/ActionButton'
import { Card } from '@/components/ui/Card'
import { IconButton } from '@/components/ui/IconButton'
import SuggestInput from '@/components/ui/SuggestInput'
import { Textarea, TextField } from '@/components/ui/TextField'

import { REDUCERS } from '../../format'
import type { PanelForm } from '../draft'
import { colourChoices } from './colourChoices'
import { FieldSelect, Toggle } from '../controls'
import { Field } from '../fields'
import { MATCHERS, VALUE_OPS, blankOverride, editableMatcher, type OverrideLinkRow, type OverrideRow } from '../overrides'
import MappingRowsEditor from './MappingRowsEditor'
import UnitPicker from '../unit/UnitPicker'

interface Props {
  // the units the dashboard's panels already write
  usedUnits?: readonly string[]
  // the series display names the preview reads, offered beside the names the overrides themselves hold
  seriesNames?: string[]
  form: PanelForm
  update: (change: Partial<PanelForm>) => void
  problem: (field: string) => string | undefined
}

// the kinds that read an override's hide-from (the drawing, the tooltip, the legend) and its transform, as the panels read them
// (a bar chart, histogram and pie chart read the chart and the legend places only)
const HIDE_PLACES: Record<string, ('Viz' | 'Tooltip' | 'Legend')[]> = {
  timeseries: ['Viz', 'Tooltip', 'Legend'], trend: ['Viz', 'Tooltip', 'Legend'], candlestick: ['Viz', 'Tooltip', 'Legend'], xychart: ['Viz', 'Tooltip', 'Legend'],
  barchart: ['Viz', 'Legend'], histogram: ['Viz', 'Legend'], piechart: ['Viz', 'Legend'],
}
// the kinds that read an override's links: a time series' data links and a table's column links
const LINK_KINDS = ['timeseries', 'table']
const TRANSFORM_KINDS = ['timeseries', 'trend']
// the one kind that reads an override's value mappings (its columns)
const MAPPING_KINDS = ['table']

/** The panel's overrides: for the series a name, a list of names, a pattern, a query or a value picks, its own unit, decimals, name, range, colour, hiding, transform, links and mappings. */
export default function OverridesEditor({ form, update, problem, seriesNames = [], usedUnits }: Props) {
  const { t } = useTranslation()
  const names = [...new Set([...seriesNames, ...form.overrides.flatMap((o) => [o.displayName, o.kind === 'byName' ? o.value : '']), form.displayName])].filter((n) => n.trim() !== '')
  const set = (i: number, change: Partial<OverrideRow>) => update({ overrides: form.overrides.map((o, j) => (j === i ? { ...o, ...change } : o)) })
  const setLink = (i: number, k: number, change: Partial<OverrideLinkRow>) => set(i, { links: form.overrides[i].links.map((l, j) => (j === k ? { ...l, ...change } : l)) })
  const valueLabel = (kind: string) => t(kind === 'byNames' ? 'dashboards.edit.ov.valueNames' : kind === 'byValue' ? 'dashboards.edit.ov.valueNumber' : 'dashboards.edit.ov.value')
  return (
    <div className="flex flex-col gap-3" data-testid="panel-overrides">
      <p className="text-xs text-fg-neutral-muted">{t('dashboards.edit.ov.hint')}</p>
      {form.overrides.map((o, i) => (
        editableMatcher(o.kind) ? (
          <Card key={i} padding="sm" className="flex flex-col gap-2" data-testid="panel-override">
            <div className="grid grid-cols-[8rem_1fr_auto] items-end gap-2">
              <Field label={t('dashboards.edit.ov.match')}>
                {(ids) => <FieldSelect size="small" ids={ids} value={o.kind} onChange={(k) => set(i, { kind: k })} options={MATCHERS.map((m) => ({ value: m, label: t(`dashboards.edit.ov.kind.${m}`) }))} />}
              </Field>
              <Field label={valueLabel(o.kind)} problem={problem(`overrides.${i}.value`)}>
                {(ids) => o.kind === 'byNames'
                  ? <Textarea size="small" mono {...ids} rows={3} value={o.value} onChange={(e) => set(i, { value: e.target.value })} className="w-full min-w-0" spellCheck={false} data-testid="panel-override-value" />
                  : <TextField size="small" {...ids} type="text" value={o.value} onChange={(e) => set(i, { value: e.target.value })} className="w-full min-w-0" data-testid="panel-override-value" />}
              </Field>
              <IconButton size="tiny" className="mb-1" aria-label={t('dashboards.edit.ov.remove', { n: i + 1 })} onClick={() => update({ overrides: form.overrides.filter((_, j) => j !== i) })} icon={<Trash2 aria-hidden className="h-3.5 w-3.5" />} />
            </div>
            {o.kind === 'byNames' && (
              <Field label={t('dashboards.edit.ov.mode')}>
                {(ids) => <FieldSelect size="small" ids={ids} value={o.mode} onChange={(m) => set(i, { mode: m === 'exclude' ? 'exclude' : 'include' })} options={[{ value: 'include', label: t('dashboards.edit.ov.modeInclude') }, { value: 'exclude', label: t('dashboards.edit.ov.modeExclude') }]} testId="panel-override-mode" />}
              </Field>
            )}
            {o.kind === 'byValue' && (
              <div className="grid grid-cols-2 gap-2">
                <Field label={t('dashboards.edit.ov.reducer')}>
                  {(ids) => <FieldSelect size="small" ids={ids} value={o.reducer} onChange={(r) => set(i, { reducer: r })} options={[...new Set([...REDUCERS, o.reducer])].map((r) => ({ value: r, label: r }))} testId="panel-override-reducer" />}
                </Field>
                <Field label={t('dashboards.edit.ov.op')}>
                  {(ids) => <FieldSelect size="small" ids={ids} value={o.op} onChange={(op) => set(i, { op })} options={[...new Set([...VALUE_OPS, o.op])].map((op) => ({ value: op, label: t(`dashboards.edit.ov.ops.${op}`, { defaultValue: op }) }))} testId="panel-override-op" />}
                </Field>
              </div>
            )}
            <div className="grid grid-cols-2 gap-2">
              {/* the unit list's button and its Clear are wider than half of the options window */}
              <Field label={t('dashboards.edit.ov.unit')} className="col-span-2">
                {() => <UnitPicker value={o.unit} onChange={(unit) => set(i, { unit })} used={usedUnits} testId="panel-override-unit" />}
              </Field>
              <Field label={t('dashboards.edit.ov.displayName')}>
                {(ids) => <TextField size="small" {...ids} type="text" value={o.displayName} onChange={(e) => set(i, { displayName: e.target.value })} className="w-full min-w-0" />}
              </Field>
              <Field label={t('dashboards.edit.ov.decimals')} problem={problem(`overrides.${i}.decimals`)}>
                {(ids) => <TextField size="small" {...ids} type="text" inputMode="decimal" value={o.decimals} onChange={(e) => set(i, { decimals: e.target.value })} className="w-full min-w-0" />}
              </Field>
              <Field label={t('dashboards.edit.ov.color')}>
                {(ids) => <FieldSelect size="small" ids={ids} value={o.color} onChange={(c) => set(i, { color: c })} options={[{ value: '', label: t('dashboards.edit.ov.ownColor') }, ...colourChoices(t, o.color)]} />}
              </Field>
              <Field label={t('dashboards.edit.ov.min')} problem={problem(`overrides.${i}.min`)}>
                {(ids) => <TextField size="small" {...ids} type="text" inputMode="decimal" value={o.min} onChange={(e) => set(i, { min: e.target.value })} className="w-full min-w-0" />}
              </Field>
              <Field label={t('dashboards.edit.ov.max')} problem={problem(`overrides.${i}.max`)}>
                {(ids) => <TextField size="small" {...ids} type="text" inputMode="decimal" value={o.max} onChange={(e) => set(i, { max: e.target.value })} className="w-full min-w-0" />}
              </Field>
              <Field label={t('dashboards.edit.ov.fillBelowTo')} hint={t('dashboards.edit.ov.fillBelowToHint')}>
                {(ids) => (
                  <SuggestInput {...ids} type="text" value={o.fillBelowTo} suggestions={names.filter((n) => n !== o.displayName && n !== o.value)} onChange={(v) => set(i, { fillBelowTo: v })} size="small" className="w-full min-w-0" data-testid="panel-override-fillbelow" />
                )}
              </Field>
              {TRANSFORM_KINDS.includes(form.kind) && (
                <Field label={t('dashboards.edit.ov.transform')}>
                  {(ids) => (
                    <FieldSelect size="small"
                      ids={ids}
                      value={o.transform}
                      onChange={(v) => set(i, { transform: v === 'negative-Y' || v === 'constant' ? v : '' })}
                      options={[{ value: '', label: t('dashboards.edit.ov.transformNone') }, { value: 'negative-Y', label: t('dashboards.edit.optv.negative-Y') }, { value: 'constant', label: t('dashboards.edit.optv.constant') }]}
                      testId="panel-override-transform"
                    />
                  )}
                </Field>
              )}
            </div>
            {HIDE_PLACES[form.kind] && (
              <div className="flex flex-col gap-1" role="group" aria-label={t('dashboards.edit.ov.hideFrom')} data-testid="panel-override-hide">
                <span className="text-xs text-fg-neutral-muted">{t('dashboards.edit.ov.hideFrom')}</span>
                <div className="flex flex-wrap gap-3">
                  {HIDE_PLACES[form.kind].includes('Viz') && <Toggle on={o.hideViz} onChange={(on) => set(i, { hideViz: on })} testId="panel-override-hide-viz">{t('dashboards.edit.ov.hideViz')}</Toggle>}
                  {HIDE_PLACES[form.kind].includes('Tooltip') && <Toggle on={o.hideTooltip} onChange={(on) => set(i, { hideTooltip: on })} testId="panel-override-hide-tooltip">{t('dashboards.edit.ov.hideTooltip')}</Toggle>}
                  {HIDE_PLACES[form.kind].includes('Legend') && <Toggle on={o.hideLegend} onChange={(on) => set(i, { hideLegend: on })} testId="panel-override-hide-legend">{t('dashboards.edit.ov.hideLegend')}</Toggle>}
                </div>
              </div>
            )}
            {LINK_KINDS.includes(form.kind) && (
            <div className="flex flex-col gap-2" data-testid="panel-override-links">
              <span className="text-xs text-fg-neutral-muted">{t('dashboards.edit.ov.links')}</span>
              {o.links.map((l, k) => (
                <Card key={k} padding="sm" className="grid grid-cols-[1fr_auto] items-end gap-2" data-testid="panel-override-link">
                  <div className="flex min-w-0 flex-col gap-2">
                    <Field label={t('dashboards.edit.panel.linkTitle')}>
                      {(ids) => <TextField size="small" {...ids} type="text" value={l.title} onChange={(e) => setLink(i, k, { title: e.target.value })} className="w-full min-w-0" data-testid="panel-override-link-title" />}
                    </Field>
                    <Field label={t('dashboards.edit.panel.linkUrl')}>
                      {(ids) => <TextField size="small" mono {...ids} type="text" value={l.url} onChange={(e) => setLink(i, k, { url: e.target.value })} className="w-full min-w-0" data-testid="panel-override-link-url" />}
                    </Field>
                    <Toggle on={l.newTab} onChange={(on) => setLink(i, k, { newTab: on })}>{t('dashboards.edit.panel.linkNewTab')}</Toggle>
                  </div>
                  <IconButton size="tiny" className="mb-1" aria-label={t('dashboards.edit.ov.linkRemove', { n: k + 1, o: i + 1 })} onClick={() => set(i, { links: o.links.filter((_, j) => j !== k) })} icon={<Trash2 aria-hidden className="h-3.5 w-3.5" />} />
                </Card>
              ))}
              <div>
                <ActionButton size="xsmall" onClick={() => set(i, { links: [...o.links, { title: '', url: '', newTab: false, oneClick: false }] })} data-testid="panel-override-link-add">
                  <Plus aria-hidden className="h-3.5 w-3.5" />
                  {t('dashboards.edit.panel.linkAdd')}
                </ActionButton>
              </div>
            </div>
            )}
            {MAPPING_KINDS.includes(form.kind) && (
              <div className="flex flex-wrap gap-3" data-testid="panel-override-column">
                <Toggle on={o.hideColumn} onChange={(on) => set(i, { hideColumn: on })} testId="panel-override-hide-column">{t('dashboards.edit.ov.hideColumn')}</Toggle>
                <Toggle on={o.inspect} onChange={(on) => set(i, { inspect: on })} testId="panel-override-inspect">{t('dashboards.edit.ov.inspect')}</Toggle>
              </div>
            )}
            {MAPPING_KINDS.includes(form.kind) && (
              <div className="flex flex-col gap-2" data-testid="panel-override-mappings">
                <span className="text-xs text-fg-neutral-muted">{t('dashboards.edit.ov.mappings')}</span>
                <MappingRowsEditor rows={o.mappings} onChange={(rows) => set(i, { mappings: rows })} problem={(f) => problem(`overrides.${i}.${f}`)} removeLabel={(n) => t('dashboards.edit.ov.mapRemove', { n, o: i + 1 })} prefix="panel-override" />
              </div>
            )}
          </Card>
        ) : (
          <p key={i} className="text-xs text-fg-neutral-muted" data-testid="panel-override-kept">{t('dashboards.edit.ov.kept', { n: i + 1, kind: o.kind })}</p>
        )
      ))}
      <div>
        <ActionButton size="xsmall" onClick={() => update({ overrides: [...form.overrides, blankOverride()] })} data-testid="panel-override-add">
          <Plus aria-hidden className="h-3.5 w-3.5" />
          {t('dashboards.edit.ov.add')}
        </ActionButton>
      </div>
    </div>
  )
}
