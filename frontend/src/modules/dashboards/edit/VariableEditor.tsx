import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'

import { ModalFrame } from '@/components/ModalFrame'
import VariableAiDraft from '../ai/VariableAiDraft'
import { modalButton } from '@/components/modalStyles'
import { useCluster } from '@/contexts/ClusterContext'
import type { Variable } from '../model'
import { applyVariableForm, EDITED_VARIABLE_KINDS, groupNamesOf, KUBERNETES_GROUPS, kubernetesGroupPick, labelPick, VARIABLE_FUNCTIONS, variableForm, variableProblems, type VariableForm } from './draft'
import { FieldSelect, Toggle } from './controls'
import { reservedVariableName } from './variableImpact'
import { Field } from './fields'
import { DateTextInput } from '@/components/DateTextInput'
import { areaClass, inputClass, problemOf, readFailedText } from './formText'
import SearchPicker from './SearchPicker'
import type { PickerItem } from './pickerList'
import { EXPR_SETTLE_MS, useDebounced } from './useDebounced'
import { useRead } from './builder/useRead'
import { listNote, type MetricsAnswer, type NamesAnswer } from './builder/source'
import { useBuilderSources } from './panel/useSources'
import { sourceChoicesFor, sourceLabel, sourceShown, sourceToSave } from './panel/sourceChoices'
import { useObsSources } from '@/hooks/useObsSources'

const NO_NAMES: NamesAnswer = { items: [], truncated: false }
const NO_METRICS: MetricsAnswer = { items: [], truncated: false }
const METRIC_ONLY = /^[A-Za-z_:][A-Za-z0-9_:]*$/
// the values listed under the pick, so the person sees what the dashboard's picker will offer
const PREVIEW_VALUES = 12

// The variable form. A variable that offers a label's values is made by picking the label: its name follows the label,
// its values are listed below the pick as they will read, and the store is asked once for the label names and once for
// the values (kept a minute, so opening the form again within it asks nothing). The rest — how the list is sorted,
// when it is read again, a pattern — is behind "More", with its usual value already chosen.
export default function VariableEditor({ variable, otherNames, laterNames = [], cluster, onApply, onClose }: { variable?: Variable; otherNames: string[]; laterNames?: string[]; cluster: string; onApply: (v: Variable) => void; onClose: () => void }) {
  const { t } = useTranslation()
  const { currentCluster } = useCluster()
  const readCluster = cluster === '*' ? currentCluster : cluster
  const builder = useBuilderSources(readCluster)
  const [form, setForm] = useState<VariableForm>(() => variableForm(variable))
  // the metrics stores the cluster names (none offered while it lists one); the names below are read from the one picked
  const obs = useObsSources(readCluster)
  // a metrics variable alone: the names and values below are read from metrics stores
  const stores = (form.kind === 'query' || form.kind === 'groupby') && (!form.store || form.store === 'prometheus') ? sourceChoicesFor(obs, form.store, form.source || undefined) : []
  const source = form.source ? builder.sourceFor(form.source).source : builder.source
  const at = form.source ? `${form.source}:` : ''
  // a name the person typed stays; until then the name follows the label picked
  const [nameTyped, setNameTyped] = useState(!!variable)
  const [tried, setTried] = useState(false)
  // the selector box stays once typed in, though its text reads as a metric name part way (node_ …)
  const [exprTyped, setExprTyped] = useState(false)
  // "__" starts the built-in variables' names (__from, __interval), so a variable of the dashboard's own may not take one
  const reserved = reservedVariableName(form.name, variable?.name)
  const problems = [...variableProblems(form, otherNames), ...(reserved ? [{ field: 'name', code: 'name' as const }] : [])]
  const p = (field: string) => (tried ? (field === 'name' && reserved ? t('dashboards.edit.variables.reservedName') : problemOf(t, problems, field)) : undefined)
  const update = (change: Partial<VariableForm>) => setForm((f) => ({ ...f, ...change }))
  const edited = (EDITED_VARIABLE_KINDS as readonly string[]).includes(form.kind)
  const choices = form.kind === 'query' || form.kind === 'custom'
  const labelValues = form.kind === 'query' && form.fn === 'label_values'
  // a variable the selector names that comes after this one in the list: it has no value yet when this one is read, so the list stays empty
  const parentsAfter = laterNames.filter((n) => new RegExp(`\\$\\{?${n}(?![A-Za-z0-9_])`).test(form.expr))
  const simpleMetric = form.expr === '' || METRIC_ONLY.test(form.expr)

  // the reads that depend on the selector go out after the typing in it stops, not on each key
  const exprSettled = useDebounced(form.expr, EXPR_SETTLE_MS)
  const metricOf = METRIC_ONLY.test(exprSettled) ? exprSettled : ''
  const names = useRead(`names:${at}${exprSettled}`, () => source.labelNames(metricOf), NO_NAMES)
  const [search, setSearch] = useState('')
  const settled = useDebounced(search, 250)
  const metrics = useRead(`metrics:${at}${settled}`, () => source.metrics(settled), NO_METRICS)
  const values = useRead(`values:${at}${form.queryLabel}:${exprSettled}`, () => source.labelValues(form.queryLabel, metricOf), NO_NAMES)
  useEffect(() => {
    if (labelValues && form.queryLabel) values.request()
    // the values of the label picked, asked again when another is picked or the metric changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [labelValues, form.queryLabel, exprSettled, at])

  const nameItems = useMemo<PickerItem[]>(() => names.answer.items.map((n) => ({ value: n, label: n })), [names.answer.items])
  const metricItems = useMemo<PickerItem[]>(() => metrics.answer.items.map((m) => ({ value: m.name, label: m.name, hint: m.type, detail: m.help })), [metrics.answer.items])

  // the label names read, as a Group by variable may offer them (at most GROUP_NAMES_MAX)
  const groupNames = useMemo(() => groupNamesOf(names.answer.items), [names.answer.items])
  const pickLabel = (label: string) => update(labelPick(form, label, { isNew: !variable, nameTyped }))
  const apply = () => {
    setTried(true)
    if (problems.length === 0) onApply(applyVariableForm(variable, form))
  }
  const failed = names.answer.failed
  return (
    <ModalFrame
      size="md"
      body="scroll"
      title={variable ? t('dashboards.edit.variables.editTitle', { name: variable.name }) : t('dashboards.edit.variables.newTitle')}
      onClose={onClose}
      testId="variable-editor"
      footer={(
        <>
          <button type="button" className={modalButton.cancel} onClick={onClose}>{t('common.cancel', { defaultValue: 'Cancel' })}</button>
          <button type="button" className={modalButton.primary} onClick={apply} data-testid="variable-editor-apply">{t('dashboards.edit.apply')}</button>
        </>
      )}
    >
      <div className="flex flex-col gap-4 pb-2">
        {tried && problems.length > 0 && <p role="alert" className="text-xs text-notice-text-failed">{t('dashboards.edit.fixFields', { count: problems.length })}</p>}

        <VariableAiDraft
          cluster={readCluster} scopeCluster={cluster} form={form} setForm={setForm}
          ensure={() => { names.request(); metrics.request() }}
          context={{ labels: names.answer.items, metrics: metrics.answer.items.map((m) => m.name), otherNames, isNew: !variable, nameTyped }}
        />

        <Field label={t('dashboards.edit.variables.kind')} hint={edited ? t(`dashboards.edit.variables.kindHint.${form.kind}`, { defaultValue: '' }) : t('dashboards.edit.variables.kindKept', { kind: form.kind })}>
          {(ids) => (
            <FieldSelect
              ids={ids}
              value={form.kind}
              disabled={!edited}
              onChange={(k) => update({ kind: k })}
              options={[...(edited ? [] : [{ value: form.kind, label: form.kind }]), ...EDITED_VARIABLE_KINDS.map((k) => ({ value: k, label: t(`dashboards.edit.variables.kindName.${k}`), hint: t(`dashboards.edit.variables.kindHint.${k}`) }))]}
              testId="variable-kind"
            />
          )}
        </Field>

        {stores.length > 0 && (
          <Field label={t('dashboards.edit.variables.source')}>
            {(ids) => (
              <FieldSelect
                ids={ids}
                value={sourceShown(stores, form.source || undefined)}
                onChange={(v) => update({ source: sourceToSave(stores, v) ?? '' })}
                options={stores.map((c) => ({ value: c.name, label: sourceLabel(c) }))}
                testId="variable-source"
              />
            )}
          </Field>
        )}

        {form.kind === 'query' && (
          <>
            {labelValues && (
              <>
                <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={t('dashboards.edit.variables.kubeGroups')} data-testid="variable-kube-groups">
                  <span className="text-xs font-medium text-slate-400">{t('dashboards.edit.variables.kubeGroups')}</span>
                  {KUBERNETES_GROUPS.map((g) => (
                    <button key={g} type="button" aria-pressed={form.queryLabel === g} className={`btn-row font-mono ${form.queryLabel === g ? 'border-primary-400 text-primary-300' : ''}`} onClick={() => { update({ ...labelPick(form, g, { isNew: !variable, nameTyped }), ...kubernetesGroupPick(g, otherNames.filter((n) => !laterNames.includes(n))) }) }} data-testid={`variable-kube-group-${g}`}>{g}</button>
                  ))}
                </div>
                {parentsAfter.length > 0 && <p className="text-xs text-notice-text-warning" data-testid="variable-parent-after">{t('dashboards.edit.variables.parentAfter', { names: parentsAfter.join(', ') })}</p>}
                <Field label={t('dashboards.edit.variables.pickLabel')} problem={p('queryLabel')} hint={failed ? readFailedText(t, failed) : t('dashboards.edit.variables.pickLabelHint')}>
                  {() => (
                    <SearchPicker
                      items={nameItems}
                      value={form.queryLabel}
                      onPick={pickLabel}
                      placeholder={t('dashboards.edit.variables.labelPlaceholder')}
                      searchPlaceholder={t('dashboards.builder.search')}
                      ariaLabel={t('dashboards.edit.variables.pickLabel')}
                      emptyText={failed ? readFailedText(t, failed) : t('dashboards.builder.noNames')}
                      custom={(text) => (/^[A-Za-z_][A-Za-z0-9_]*$/.test(text) ? { value: text, label: text, hint: t('dashboards.builder.useTyped') } : null)}
                      note={listNote(t, names.answer)}
                      onOpen={names.request}
                      loading={names.loading}
                      testId="variable-label-name"
                    />
                  )}
                </Field>
                {form.queryLabel && (
                  <div className="flex flex-col gap-1" data-testid="variable-values">
                    <p className="text-xs font-medium text-ink">{t('dashboards.edit.variables.valuesTitle', { count: values.answer.items.length })}{values.answer.truncated || values.answer.warnings ? ` · ${listNote(t, values.answer)}` : ''}</p>
                    {values.loading
                      ? <p className="text-xs text-slate-400">{t('dashboards.variables.loading')}</p>
                      : values.answer.failed
                        ? <p className="text-xs text-notice-text-failed">{readFailedText(t, values.answer.failed)}</p>
                        : values.answer.items.length === 0
                          ? <p className="text-xs text-slate-400">{t('dashboards.builder.noValues')}</p>
                          : (
                            <ul className="flex flex-wrap gap-1.5">
                              {values.answer.items.slice(0, PREVIEW_VALUES).map((v) => <li key={v} className="rounded-md border border-hairline bg-slate-800 px-2 py-0.5 font-mono text-xs text-ink">{v}</li>)}
                              {values.answer.items.length > PREVIEW_VALUES && <li className="px-1 py-0.5 text-xs text-slate-400">{t('dashboards.edit.variables.moreValues', { count: values.answer.items.length - PREVIEW_VALUES })}</li>}
                            </ul>
                          )}
                  </div>
                )}
              </>
            )}
            {simpleMetric && form.fn !== 'query_result' && form.fn !== 'metrics' && (
              <Field label={t('dashboards.edit.variables.narrow')} hint={t('dashboards.edit.variables.narrowHint')}>
                {() => (
                  <div className="flex items-center gap-2">
                    <SearchPicker
                      items={metricItems}
                      value={form.expr}
                      onPick={(m) => update({ expr: m })}
                      remote
                      onSearch={setSearch}
                      placeholder={t('dashboards.edit.variables.anyMetric')}
                      searchPlaceholder={t('dashboards.builder.search')}
                      ariaLabel={t('dashboards.edit.variables.narrow')}
                      emptyText={metrics.answer.failed ? readFailedText(t, metrics.answer.failed) : t('dashboards.builder.noMetrics')}
                      note={listNote(t, metrics.answer)}
                      onOpen={metrics.request}
                      loading={metrics.loading}
                      className="min-w-48 flex-1"
                      testId="variable-metric"
                    />
                    {form.expr && <button type="button" className="btn-row" onClick={() => update({ expr: '' })} data-testid="variable-metric-clear">{t('dashboards.unit.clear')}</button>}
                  </div>
                )}
              </Field>
            )}
          </>
        )}

        {(form.kind === 'custom' || form.kind === 'interval' || form.kind === 'groupby') && (
          <Field label={form.kind === 'groupby' ? t('dashboards.edit.variables.groupLabels') : t('dashboards.edit.variables.options')} problem={p('options')} hint={form.kind === 'custom' ? t('dashboards.edit.variables.optionsHint') : form.kind === 'groupby' ? t('dashboards.edit.variables.groupLabelsHint') : t('dashboards.edit.variables.intervalsHint')}>
            {(ids) => <input {...ids} type="text" value={form.options} onChange={(e) => update({ options: e.target.value })} className={inputClass} data-testid="variable-options" />}
          </Field>
        )}
        {form.kind === 'groupby' && (
          <div className="flex flex-wrap items-center gap-2" data-testid="variable-group-names">
            <button type="button" className="btn-row" onClick={names.request} disabled={names.loading} data-testid="variable-group-read">{t('dashboards.edit.variables.groupRead')}</button>
            {groupNames.length > 0 && (
              <button type="button" className="btn-row" onClick={() => update({ options: groupNames.join(', ') })} data-testid="variable-group-use">{t('dashboards.edit.variables.groupUse', { count: groupNames.length })}</button>
            )}
            {failed && <span className="text-xs text-notice-text-failed">{readFailedText(t, failed)}</span>}
          </div>
        )}
        {form.kind === 'interval' && (
          <div className="flex flex-col gap-3">
            <Toggle on={form.auto} onChange={(on) => update({ auto: on })}>{t('dashboards.edit.variables.auto')}</Toggle>
            {form.auto && (
              <div className="grid grid-cols-2 gap-3">
                <Field label={t('dashboards.edit.variables.autoCount')} problem={p('autoCount')}>
                  {(ids) => <input {...ids} type="text" inputMode="numeric" value={form.autoCount} onChange={(e) => update({ autoCount: e.target.value })} className={inputClass} />}
                </Field>
                <Field label={t('dashboards.edit.variables.autoMin')}>
                  {(ids) => <input {...ids} type="text" value={form.autoMin} onChange={(e) => update({ autoMin: e.target.value })} className={inputClass} />}
                </Field>
              </div>
            )}
          </div>
        )}
        {(form.kind === 'textbox' || form.kind === 'constant') && (
          <Field label={form.kind === 'textbox' ? t('dashboards.edit.variables.defaultValue') : t('dashboards.edit.variables.value')}>
            {(ids) => <input {...ids} type="text" value={form.value} onChange={(e) => update({ value: e.target.value })} className={inputClass} data-testid="variable-value" />}
          </Field>
        )}
        {form.kind === 'date' && (
          <>
            <Field label={t('dashboards.edit.variables.dateDay')} problem={p('value')} hint={t('dashboards.edit.variables.dateDayHint')}>
              {(ids) => <DateTextInput id={ids.id} ariaDescribedBy={ids['aria-describedby']} ariaInvalid={!!ids['aria-invalid']} value={form.value} onChange={(value) => update({ value: value.trim() })} className="h-10" testId="variable-date-day" />}
            </Field>
            <Field label={t('dashboards.edit.variables.dateFormat')} hint={t('dashboards.edit.variables.dateFormatHint')}>
              {(ids) => <input {...ids} type="text" value={form.dateFormat} placeholder="YYYY-MM-DD" onChange={(e) => update({ dateFormat: e.target.value })} className={inputClass} data-testid="variable-date-format" />}
            </Field>
            <Field label={t('dashboards.edit.variables.dateZone')} problem={p('dateZone')} hint={t('dashboards.edit.variables.dateZoneHint')}>
              {(ids) => <input {...ids} type="text" value={form.dateZone} placeholder="Asia/Seoul" onChange={(e) => update({ dateZone: e.target.value })} className={inputClass} data-testid="variable-date-zone" />}
            </Field>
          </>
        )}
        {form.kind === 'cluster' && <p className="text-xs text-slate-400">{t('dashboards.edit.variables.clusterHint')}</p>}

        {choices && (
          <div className="flex flex-col gap-2">
            <Toggle on={form.multi} onChange={(on) => update({ multi: on })} testId="variable-multi">{t('dashboards.edit.variables.multi')}</Toggle>
            <Toggle on={form.includeAll} onChange={(on) => update({ includeAll: on })} testId="variable-include-all">{t('dashboards.edit.variables.includeAll')}</Toggle>
            <Toggle on={form.allowCustom} onChange={(on) => update({ allowCustom: on })} testId="variable-allow-custom">{t('dashboards.edit.variables.allowCustom')}</Toggle>
            <Toggle on={form.required} onChange={(on) => update({ required: on })} testId="variable-required">{t('dashboards.edit.variables.required')}</Toggle>
          </div>
        )}

        <Field label={t('dashboards.edit.variables.name')} problem={p('name')} hint={nameTyped ? t('dashboards.edit.variables.nameHint') : t('dashboards.edit.variables.nameFollows')}>
          {(ids) => <input {...ids} type="text" value={form.name} onChange={(e) => { setNameTyped(true); update({ name: e.target.value }) }} className={`${inputClass} font-mono`} data-testid="variable-name" />}
        </Field>

        <details className="rounded-xl border border-hairline bg-slate-800" data-testid="variable-more">
          <summary className="min-h-8 cursor-pointer select-none rounded-xl px-3 py-1.5 text-sm font-medium text-ink focus-visible:outline-2 focus-visible:outline-primary-400">{t('dashboards.edit.variables.more')}</summary>
          <div className="grid grid-cols-1 gap-3 border-t border-hairline p-3 md:grid-cols-2">
            <Field label={t('dashboards.edit.variables.label')} hint={t('dashboards.edit.variables.labelAuto')}>
              {(ids) => <input {...ids} type="text" value={form.label} placeholder={form.name} onChange={(e) => update({ label: e.target.value })} className={inputClass} />}
            </Field>
            <Field label={t('dashboards.edit.variables.hide')}>
              {(ids) => (
                <FieldSelect
                  ids={ids}
                  value={form.hide}
                  onChange={(v) => update({ hide: v })}
                  options={[{ value: '0', label: t('dashboards.edit.variables.hideNone') }, { value: '1', label: t('dashboards.edit.variables.hideLabel') }, { value: '2', label: t('dashboards.edit.variables.hideAll') }]}
                />
              )}
            </Field>
            {form.kind === 'query' && (
              <>
                <Field label={t('dashboards.edit.variables.fn')} hint={t(`dashboards.edit.variables.fnHint.${form.fn}`, { defaultValue: '' })}>
                  {(ids) => <FieldSelect ids={ids} value={form.fn} onChange={(fn) => update({ fn })} options={[...new Set([...VARIABLE_FUNCTIONS, form.fn])].map((fn) => ({ value: fn, label: fn, hint: t(`dashboards.edit.variables.fnHint.${fn}`, { defaultValue: '' }) }))} testId="variable-fn" />}
                </Field>
                {(!simpleMetric || exprTyped || form.fn === 'query_result' || form.fn === 'metrics') && (
                  <Field
                    label={form.fn === 'metrics' ? t('dashboards.edit.variables.pattern') : form.fn === 'query_result' ? t('dashboards.edit.panel.expr') : t('dashboards.edit.variables.selector')}
                    problem={p('expr')}
                    className="md:col-span-2"
                  >
                    {(ids) => <textarea {...ids} rows={2} value={form.expr} onChange={(e) => { setExprTyped(true); update({ expr: e.target.value }) }} className={areaClass} spellCheck={false} data-testid="variable-expr" />}
                  </Field>
                )}
                <Field label={t('dashboards.edit.variables.regex')} hint={t('dashboards.edit.variables.regexHint')}>
                  {(ids) => <input {...ids} type="text" value={form.regex} onChange={(e) => update({ regex: e.target.value })} className={`${inputClass} font-mono`} placeholder="/(.*)/" />}
                </Field>
                <Field label={t('dashboards.edit.variables.sort')}>
                  {(ids) => <FieldSelect ids={ids} value={form.sort} onChange={(v) => update({ sort: v })} options={['0', '1', '2', '3', '4', '5', '6', '7', '8'].map((s) => ({ value: s, label: sortName(t, s) }))} />}
                </Field>
                <Field label={t('dashboards.edit.variables.refresh')}>
                  {(ids) => (
                    <FieldSelect
                      ids={ids}
                      value={form.refresh}
                      onChange={(v) => update({ refresh: v })}
                      options={[{ value: 'load', label: t('dashboards.edit.variables.onLoad') }, { value: 'timeRange', label: t('dashboards.edit.variables.onTimeRange') }]}
                    />
                  )}
                </Field>
              </>
            )}
            {choices && form.includeAll && (
              <Field label={t('dashboards.edit.variables.allValue')} hint={t('dashboards.edit.variables.allValueHint')}>
                {(ids) => <input {...ids} type="text" value={form.allValue} onChange={(e) => update({ allValue: e.target.value })} className={`${inputClass} font-mono`} placeholder=".*" />}
              </Field>
            )}
          </div>
        </details>
      </div>
    </ModalFrame>
  )
}

function sortName(t: TFunction, s: string): string {
  switch (s) {
    case '1': return t('dashboards.edit.variables.sortAlphaAsc')
    case '2': return t('dashboards.edit.variables.sortAlphaDesc')
    case '3': return t('dashboards.edit.variables.sortNumAsc')
    case '4': return t('dashboards.edit.variables.sortNumDesc')
    case '5': return t('dashboards.edit.variables.sortCaseAsc')
    case '6': return t('dashboards.edit.variables.sortCaseDesc')
    case '7': return t('dashboards.edit.variables.sortNaturalAsc')
    case '8': return t('dashboards.edit.variables.sortNaturalDesc')
    default: return t('dashboards.edit.variables.sortNone')
  }
}
