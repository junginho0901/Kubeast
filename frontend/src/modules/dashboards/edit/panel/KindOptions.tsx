import { useTranslation } from 'react-i18next'

import { FieldSelect, Segmented, Toggle } from '../controls'
import { Field } from '../fields'
import { REDUCERS } from '../../format'
import { getAt, hasKindOptions as hasDistributionOptions, parseOptions, setAt, withLabel, type OptionKind } from './kindValues'
import { readOptions, visibleSpecs, writeOptions } from './optionSpecs'

interface DistributionProps {
  kind: OptionKind
  // the panel's options JSON as the form holds it, and its change
  options: string
  onChange: (options: string) => void
}

// The choices of a heatmap, histogram, bar chart or pie chart, as buttons and lists in place of typed JSON: each reads
// and writes one of Grafana's option names (rowsFrame.layout, bucketCount, orientation, pieType …) in the options text,
// which stays what "Kind options (JSON)" shows. While that text is not valid JSON the controls wait.
function DistributionOptions({ kind, options, onChange }: DistributionProps) {
  const { t } = useTranslation()
  const bag = parseOptions(options)
  if (bag === null) return <p className="text-xs text-fg-neutral-muted" data-testid="kind-options-wait">{t('dashboards.edit.opt.fixJson')}</p>
  const set = (path: string, value: unknown) => onChange(setAt(bag, path, value))
  const text = (key: string) => t(`dashboards.edit.opt.${key}`)
  const str = (path: string, fallback: string) => {
    const v = getAt(bag, path)
    return typeof v === 'string' ? v : fallback
  }
  const flag = (path: string, fallback: boolean) => {
    const v = getAt(bag, path)
    return typeof v === 'boolean' ? v : fallback
  }
  const pick = (path: string, fallback: string, values: string[], label: string, testId: string) => (
    <Segmented label={label} value={str(path, fallback)} onChange={(v) => set(path, v)} options={values.map((v) => ({ value: v, label: text(`v.${path}.${v}`) }))} testId={testId} />
  )
  return (
    <div className="flex flex-col gap-3" data-testid={`kind-options-${kind}`}>
      {kind === 'heatmap' && (
        <>
          <Field label={text('rowsLayout')} hint={text('rowsLayoutHint')}>
            {(ids) => (
              <FieldSelect size="small"
                ids={ids}
                value={str('rowsFrame.layout', 'auto')}
                onChange={(v) => set('rowsFrame.layout', v === 'auto' ? undefined : v)}
                options={['auto', 'le', 'ge', 'unknown'].map((v) => ({ value: v, label: text(`layout.${v}`), hint: text(`layoutHint.${v}`) }))}
                testId="opt-rows-layout"
              />
            )}
          </Field>
          <Toggle on={flag('calculate', false)} onChange={(on) => set('calculate', on ? true : undefined)} hint={text('calculateHint')} testId="opt-calculate">{text('calculate')}</Toggle>
          <Field label={text('colorScale')} hint={text('colorScaleHint')}>
            {(ids) => (
              <FieldSelect size="small"
                ids={ids}
                value={str('color.scale', 'exponential')}
                onChange={(v) => set('color.scale', v === 'exponential' ? undefined : v)}
                options={['exponential', 'linear'].map((v) => ({ value: v, label: text(`v.color.scale.${v}`) }))}
                testId="opt-color-scale"
              />
            )}
          </Field>
          <Toggle on={flag('yAxis.reverse', false)} onChange={(on) => set('yAxis.reverse', on ? true : undefined)} testId="opt-reverse">{text('reverse')}</Toggle>
          <Toggle on={flag('legend.show', true)} onChange={(on) => set('legend.show', on ? undefined : false)} testId="opt-legend-show">{text('legendShow')}</Toggle>
        </>
      )}
      {kind === 'histogram' && (
        <>
          <Field label={text('bucketCount')} hint={text('bucketCountHint')}>
            {(ids) => (
              <FieldSelect size="small"
                ids={ids}
                value={typeof getAt(bag, 'bucketCount') === 'number' ? String(getAt(bag, 'bucketCount')) : ''}
                onChange={(v) => set('bucketCount', v === '' ? undefined : Number(v))}
                options={[{ value: '', label: t('dashboards.edit.wb.autoValue', { value: 30 }) }, ...[10, 20, 50, 100].map((n) => ({ value: String(n), label: String(n) }))]}
                testId="opt-bucket-count"
              />
            )}
          </Field>
          <Toggle on={flag('combine', false)} onChange={(on) => set('combine', on ? true : undefined)} hint={text('combineHint')} testId="opt-combine">{text('combine')}</Toggle>
        </>
      )}
      {kind === 'barchart' && (
        <>
          {pick('orientation', 'auto', ['auto', 'horizontal', 'vertical'], text('orientation'), 'opt-orientation')}
          {pick('stacking', 'none', ['none', 'normal', 'percent'], text('stacking'), 'opt-stacking')}
          {pick('showValue', 'auto', ['auto', 'always', 'never'], text('showValue'), 'opt-show-value')}
          <Segmented
            label={text('barWidth')}
            value={String(getAt(bag, 'barWidth') ?? 0.97)}
            onChange={(v) => set('barWidth', Number(v) === 0.97 ? undefined : Number(v))}
            options={[{ value: '0.5', label: text('barWidths.thin') }, { value: '0.8', label: text('barWidths.normal') }, { value: '0.97', label: text('barWidths.wide') }]}
            testId="opt-bar-width"
          />
        </>
      )}
      {kind === 'piechart' && (
        <>
          {pick('pieType', 'pie', ['pie', 'donut'], text('pieType'), 'opt-pie-type')}
          <Toggle on={flag('legend.showLegend', true)} onChange={(on) => set('legend.showLegend', on ? undefined : false)} testId="opt-legend">{text('legendShow')}</Toggle>
          <Toggle on={Array.isArray(bag.displayLabels) && (bag.displayLabels as unknown[]).includes('value')} onChange={(on) => set('displayLabels', withLabel(bag, 'value', on))} testId="opt-label-value">{text('labelValue')}</Toggle>
          <Toggle on={Array.isArray(bag.displayLabels) && (bag.displayLabels as unknown[]).includes('percent')} onChange={(on) => set('displayLabels', withLabel(bag, 'percent', on))} testId="opt-label-percent">{text('labelPercent')}</Toggle>
        </>
      )}
      {(kind === 'barchart' || kind === 'piechart') && (
        <Field label={text('calc')} hint={text('calcHint')}>
          {(ids) => (
            <FieldSelect size="small"
              ids={ids}
              value={Array.isArray(getAt(bag, 'reduceOptions.calcs')) ? String((getAt(bag, 'reduceOptions.calcs') as unknown[])[0]) : 'lastNotNull'}
              onChange={(v) => set('reduceOptions.calcs', [v])}
              options={REDUCERS.map((c) => ({ value: c, label: c }))}
              testId="opt-calc"
            />
          )}
        </Field>
      )}
    </div>
  )
}

interface SpecProps {
  kind: string
  // the form's options text
  options: string
  onChange: (options: string) => void
  // the names of the series the preview read, for the pick of one
  seriesNames: string[]
}

// The chosen options of a kind: switches, a few choices side by side and the pick of one series, each choice with its
// one line of what it does. Nothing is typed. Writing one rewrites the options text, so the Advanced box shows it.
function SpecOptions({ kind, options, onChange, seriesNames }: SpecProps) {
  const { t } = useTranslation()
  const o = readOptions(options)
  if (o === null) return <p className="text-xs text-fg-neutral-muted" data-testid="kind-options-json">{t('dashboards.edit.kindopt.notJson')}</p>
  const specs = visibleSpecs(kind, o)
  return (
    <div className="flex flex-col gap-3" data-testid="kind-options" data-kind={kind}>
      {specs.map((s) => {
        const label = t(`dashboards.edit.kindopt.${kind}.${s.id}`, { defaultValue: t(`dashboards.edit.kindopt.${s.id}`) })
        if (s.type === 'toggle') {
          return <Toggle key={s.id} on={s.get(o)} onChange={(on) => onChange(writeOptions(s.set(o, on)))} hint={t(`dashboards.edit.kindopt.${s.id}Hint`)} testId={`kind-option-${s.id}`}>{label}</Toggle>
        }
        if (s.type === 'choice') {
          return (
            <div key={s.id} className="flex flex-col gap-1">
              <span className="text-xs text-fg-neutral-muted">{label}</span>
              <Segmented
                label={label}
                value={s.get(o)}
                onChange={(v) => onChange(writeOptions(s.set(o, v)))}
                options={s.choices.map((c) => ({ value: c.value, label: t(`dashboards.edit.kindopt.c.${c.key}`), hint: t(`dashboards.edit.kindopt.c.${c.key}Hint`), testId: `kind-option-${s.id}-${c.key}` }))}
                testId={`kind-option-${s.id}`}
              />
            </div>
          )
        }
        const current = s.get(o)
        const names = [...new Set([...seriesNames, current].filter(Boolean))]
        return (
          <Field key={s.id} label={label} hint={current ? undefined : t(`dashboards.edit.kindopt.seriesAuto.${s.role}`, { defaultValue: t('dashboards.edit.kindopt.seriesAuto.other', { role: s.role }) })}>
            {(ids) => (
              <FieldSelect size="small"
                ids={ids}
                value={current}
                onChange={(v) => onChange(writeOptions(s.set(o, v)))}
                options={[{ value: '', label: t('dashboards.edit.wb.auto') }, ...names.map((n) => ({ value: n, label: n }))]}
                testId={`kind-option-${s.id}`}
              />
            )}
          </Field>
        )
      })}
    </div>
  )
}

interface Props {
  kind: string
  // the form's options text
  options: string
  onChange: (options: string) => void
  // the names of the series the preview read, for the pick of one
  seriesNames?: string[]
}

// The distribution kinds (heatmap, histogram, bar chart, pie chart) and the state, trend, XY and candle kinds each keep
// their own list of choices; both write the options text.
export default function KindOptions({ kind, options, onChange, seriesNames = [] }: Props) {
  if (hasDistributionOptions(kind)) return DistributionOptions({ kind, options, onChange })
  return SpecOptions({ kind, options, onChange, seriesNames })
}
