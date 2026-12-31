import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'

import VariableAiDraft from '../ai/VariableAiDraft'
import { ActionButton } from '@/components/ui/ActionButton'
import { Dialog } from '@/components/ui/Dialog'
import { Accordion } from '@/components/ui/Accordion'
import { Badge } from '@/components/ui/Badge'
import { Chip, ChipGroup } from '@/components/ui/Chip'
import { LoadingSection } from '@/components/ui/LoadingSection'
import { TextField, Textarea } from '@/components/ui/TextField'
import { useCluster } from '@/contexts/ClusterContext'
import { definitionOf, LIBRARY_VARIABLE_KINDS, libraryVariablesApi, variableFromLibrary, variableRefOf, type LibraryVariableEnvelope } from '../libraryVariables'
import type { LibraryVisibility } from '../libraryPanels'
import { errorText } from '../variableState'
import { refusedViewOnlyBy } from '../writes'
import type { Variable } from '../model'
import { applyVariableForm, EDITED_VARIABLE_KINDS, groupNamesOf, KUBERNETES_GROUPS, kubernetesGroupPick, labelPick, VARIABLE_FUNCTIONS, variableForm, variableProblems, type VariableForm } from './draft'
import { FieldSelect, Toggle } from './controls'
import { reservedVariableName } from './variableImpact'
import { Field } from './fields'
import { DateTextInput } from '@/components/ui/DateTextInput'
import { problemOf, readFailedText } from './formText'
import SearchPicker from './SearchPicker'
import type { PickerItem } from './pickerList'
import { EXPR_SETTLE_MS, useDebounced } from './useDebounced'
import { useRead } from './builder/useRead'
import { listNote, type MetricsAnswer, type NamesAnswer } from './builder/source'
import { useBuilderSources } from './panel/useSources'
import { sourceChoicesFor, sourceLabel, sourceShown, sourceToSave } from './panel/sourceChoices'
import { useObsSources } from '@/hooks/useObsSources'
import { Divider } from '@/components/ui/Divider'

const NO_NAMES: NamesAnswer = { items: [], truncated: false }
const NO_METRICS: MetricsAnswer = { items: [], truncated: false }
const METRIC_ONLY = /^[A-Za-z_:][A-Za-z0-9_:]*$/
// the values listed under the pick, so the person sees what the dashboard's picker will offer
const PREVIEW_VALUES = 12

/** What the editor of a linked variable is given (LinkedVariableEditor): the library variable as it is now and the save to it. */
export interface LinkedLibrary {
  // the library variable was read: a change of the definition can be saved to it
  ready: boolean
  // why this person may not save it ("view only", or no write on its cluster), as a key of dashboards.viewOnly
  closed?: 'libraryAsk' | 'libraryNoWrite' | null
  // it is not there to read (404): the form is read only and can only be unlinked
  gone: boolean
  // why the library variable could not be read, where it is not gone
  failure?: string
  // asks first, then saves the definition; null where the person said no
  save: (definition: Variable) => Promise<LibraryVariableEnvelope | null>
}

// The variable form. A variable that offers a label's values is made by picking the label: its name follows the label,
// its values are listed below the pick as they will read, and the store is asked once for the label names and once for
// the values (kept a minute, so opening the form again within it asks nothing). The rest — how the list is sorted,
// when it is read again, a pattern — is behind "More", with its usual value already chosen.
export default function VariableEditor({ variable, otherNames, laterNames = [], cluster, library = false, linked, onUnlink, onApply, onClose }: { variable?: Variable; otherNames: string[]; laterNames?: string[]; cluster: string; library?: boolean; linked?: LinkedLibrary; onUnlink?: () => void; onApply: (v: Variable) => void; onClose: () => void }) {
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
  // a list that could not be read is read again by the next press of the AI draft
  const [again, setAgain] = useState(0)
  const names = useRead(`names:${at}${exprSettled}:${again}`, () => source.labelNames(metricOf), NO_NAMES)
  const [search, setSearch] = useState('')
  const settled = useDebounced(search, 250)
  const metrics = useRead(`metrics:${at}${settled}:${again}`, () => source.metrics(settled), NO_METRICS)
  const values = useRead(`values:${at}${form.queryLabel}:${exprSettled}`, () => source.labelValues(form.queryLabel, metricOf), NO_NAMES)
  useEffect(() => {
    if (labelValues && form.queryLabel) values.request()
    // the values of the label picked, asked again when another is picked or the metric changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [labelValues, form.queryLabel, exprSettled, at])

  const nameItems = useMemo<PickerItem[]>(() => names.answer.items.map((n) => ({ value: n, label: n })), [names.answer.items])
  const metricItems = useMemo<PickerItem[]>(() => metrics.answer.items.map((m) => ({ value: m.name, label: m.name, hint: m.types_differ ? t('dashboards.builder.typesDiffer') : m.type, detail: m.help })), [metrics.answer.items, t])

  // the label names read, as a Group by variable may offer them (at most GROUP_NAMES_MAX)
  const groupNames = useMemo(() => groupNamesOf(names.answer.items), [names.answer.items])
  const pickLabel = (label: string) => update(labelPick(form, label, { isNew: !variable, nameTyped }))
  // A linked variable's definition is the library variable's: it is saved there, never with the dashboard. Its name and
  // hide are the dashboard's own.
  const link = variable?.libraryVariable
  const gone = !!linked?.gone
  // a date variable's picked day is the dashboard's own value, as its name and hide are
  const definitionPart = ({ name: _name, hide: _hide, ...rest }: VariableForm) => JSON.stringify(rest.kind === 'date' ? { ...rest, value: '' } : rest)
  const redefined = !!link && definitionPart(form) !== definitionPart(variableForm(variable))
  const [busy, setBusy] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [visibility, setVisibility] = useState<LibraryVisibility>('shared')

  // the variable as the dashboard holds it after Apply: a linked one keeps its definition, only its name and hide change
  const applied = (): Variable => {
    if (!link || !variable) return applyVariableForm(variable, form)
    const out: Variable = { ...variable, name: form.name }
    if (Number(form.hide)) out.hide = Number(form.hide)
    else delete out.hide
    if (form.kind === 'date') out.current = applyVariableForm(variable, form).current
    return out
  }
  const apply = () => {
    setTried(true)
    if (problems.length === 0) onApply(applied())
  }
  const run = async (fn: () => Promise<void>) => {
    setBusy(true)
    setSaveError('')
    try {
      await fn()
    } catch (err) {
      setSaveError(refusedViewOnlyBy(err) ? t('dashboards.viewOnly.libraryAsk') : (err as { response?: { status?: number; data?: { uses?: unknown } } })?.response?.status === 409 && link && typeof (err as { response: { data?: { uses?: unknown } } }).response.data?.uses !== 'number'
        ? t('dashboards.libraryVariables.conflict') : t('dashboards.library.failed', { reason: errorText(err) }))
    } finally {
      setBusy(false)
    }
  }
  const saveToLibrary = async () => {
    setTried(true)
    if (problems.length > 0 || !linked) return
    await run(async () => {
      const saved = await linked.save(definitionOf(applyVariableForm(variable, form)))
      // made again from the answer: a field saved empty is absent from it and must not stay from the draft
      if (saved) onApply(variableFromLibrary(saved, form.name, applied()))
    })
  }
  const saveAs = async () => {
    setTried(true)
    if (problems.length > 0) return
    await run(async () => {
      const out = applyVariableForm(variable, form)
      const made = await libraryVariablesApi.create({ name: out.name, cluster: cluster || '*', visibility, variable: definitionOf(out) })
      onApply({ ...out, libraryVariable: { ...variableRefOf(made), uses: 0 } })
    })
  }
  const failed = names.answer.failed
  return (
    <Dialog
      size="md"
      body="scroll"
      title={variable ? t('dashboards.edit.variables.editTitle', { name: variable.name }) : t('dashboards.edit.variables.newTitle')}
      onClose={onClose}
      busy={busy}
      testId="variable-editor"
      footer={(
        <>
          <ActionButton size="small" className="hit-area-40" onClick={onClose}>{t('common.cancel', { defaultValue: 'Cancel' })}</ActionButton>
          {gone
            ? onUnlink && <ActionButton size="small" onClick={onUnlink} data-testid="variable-editor-unlink">{t('dashboards.libraryVariables.unlink')}</ActionButton>
            : redefined
              ? <ActionButton size="small" variant="brandSolid" onClick={() => void saveToLibrary()} loading={busy} disabled={busy || !linked?.ready} data-testid="variable-editor-save-library">{t('dashboards.libraryVariables.saveChanges')}</ActionButton>
              : <ActionButton size="small" variant="brandSolid" onClick={apply} disabled={busy} data-testid="variable-editor-apply">{t('dashboards.edit.apply')}</ActionButton>}
        </>
      )}
    >
      <fieldset className="flex min-w-0 flex-col gap-4 pb-2" disabled={gone}>
        {saveError && <p role="alert" className="text-xs text-fg-critical" data-testid="variable-editor-error">{saveError}</p>}
        {linked?.failure && <p role="alert" className="text-xs text-fg-critical" data-testid="variable-editor-read-failed">{t('dashboards.library.failed', { reason: linked.failure })}</p>}
        {linked?.closed && <p role="status" className="text-xs text-fg-warning-contrast" data-testid="variable-editor-view-only">{t(`dashboards.viewOnly.${linked.closed}`)}</p>}
        {link && <p role="status" className="text-xs text-fg-neutral-muted" data-testid="variable-editor-linked">{gone ? t('dashboards.libraryVariables.missing') : t('dashboards.libraryVariables.badge', { name: link.name ?? '', count: link.uses ?? 0 })}</p>}
        {tried && problems.length > 0 && <p role="alert" className="text-xs text-fg-critical">{t('dashboards.edit.fixFields', { count: problems.length })}</p>}

        {!link && <VariableAiDraft
          cluster={readCluster} scopeCluster={cluster} form={form} setForm={setForm}
          ensure={() => {
            if (!names.loading && !metrics.loading && (names.answer.failed || metrics.answer.failed)) setAgain((n) => n + 1)
            names.request(); metrics.request()
          }}
          reading={names.loading || metrics.loading} labelRead={names.answer} metricRead={metrics.answer}
          context={{ labels: names.answer.items, metrics: metrics.answer.items.map((m) => m.name), otherNames, isNew: !variable, nameTyped }}
        />}

        <Field label={t('dashboards.edit.variables.kind')} hint={edited ? t(`dashboards.edit.variables.kindHint.${form.kind}`, { defaultValue: '' }) : t('dashboards.edit.variables.kindKept', { kind: form.kind })}>
          {(ids) => (
            <FieldSelect
              ids={ids}
              value={form.kind}
              disabled={!edited || !!link}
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
                <ChipGroup className="items-center" aria-label={t('dashboards.edit.variables.kubeGroups')} data-testid="variable-kube-groups">
                  <span className="text-xs font-medium text-fg-neutral-muted">{t('dashboards.edit.variables.kubeGroups')}</span>
                  {KUBERNETES_GROUPS.map((g) => (
                    <Chip key={g} selected={form.queryLabel === g} className="font-mono" onClick={() => { update({ ...labelPick(form, g, { isNew: !variable, nameTyped }), ...kubernetesGroupPick(g, otherNames.filter((n) => !laterNames.includes(n))) }) }} data-testid={`variable-kube-group-${g}`}>{g}</Chip>
                  ))}
                </ChipGroup>
                {parentsAfter.length > 0 && <p className="text-xs text-fg-warning-contrast" data-testid="variable-parent-after">{t('dashboards.edit.variables.parentAfter', { names: parentsAfter.join(', ') })}</p>}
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
                    <p className="text-xs font-medium text-fg-neutral">{t('dashboards.edit.variables.valuesTitle', { count: values.answer.items.length })}{values.answer.truncated || values.answer.warnings ? ` · ${listNote(t, values.answer)}` : ''}</p>
                    {values.loading
                      ? <LoadingSection size={24} label={t('dashboards.variables.loading')} />
                      : values.answer.failed
                        ? <p className="text-xs text-fg-critical">{readFailedText(t, values.answer.failed)}</p>
                        : values.answer.items.length === 0
                          ? <p className="text-xs text-fg-neutral-muted">{t('dashboards.builder.noValues')}</p>
                          : (
                            <ul className="flex flex-wrap gap-1.5">
                              {values.answer.items.slice(0, PREVIEW_VALUES).map((v) => <li key={v}><Badge className="font-mono">{v}</Badge></li>)}
                              {values.answer.items.length > PREVIEW_VALUES && <li className="px-1 py-0.5 text-xs text-fg-neutral-muted">{t('dashboards.edit.variables.moreValues', { count: values.answer.items.length - PREVIEW_VALUES })}</li>}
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
                    {form.expr && <ActionButton size="xsmall" onClick={() => update({ expr: '' })} data-testid="variable-metric-clear">{t('dashboards.unit.clear')}</ActionButton>}
                  </div>
                )}
              </Field>
            )}
          </>
        )}

        {(form.kind === 'custom' || form.kind === 'interval' || form.kind === 'groupby') && (
          <Field label={form.kind === 'groupby' ? t('dashboards.edit.variables.groupLabels') : t('dashboards.edit.variables.options')} problem={p('options')} hint={form.kind === 'custom' ? t('dashboards.edit.variables.optionsHint') : form.kind === 'groupby' ? t('dashboards.edit.variables.groupLabelsHint') : t('dashboards.edit.variables.intervalsHint')}>
            {(ids) => <TextField {...ids} value={form.options} onChange={(e) => update({ options: e.target.value })} className="w-full min-w-0" data-testid="variable-options" />}
          </Field>
        )}
        {form.kind === 'groupby' && (
          <div className="flex flex-wrap items-center gap-2" data-testid="variable-group-names">
            <ActionButton size="xsmall" onClick={names.request} loading={names.loading} disabled={names.loading} data-testid="variable-group-read">{t('dashboards.edit.variables.groupRead')}</ActionButton>
            {groupNames.length > 0 && (
              <ActionButton size="xsmall" onClick={() => update({ options: groupNames.join(', ') })} data-testid="variable-group-use">{t('dashboards.edit.variables.groupUse', { count: groupNames.length })}</ActionButton>
            )}
            {failed && <span className="text-xs text-fg-critical">{readFailedText(t, failed)}</span>}
          </div>
        )}
        {form.kind === 'interval' && (
          <div className="flex flex-col gap-3">
            <Toggle on={form.auto} onChange={(on) => update({ auto: on })}>{t('dashboards.edit.variables.auto')}</Toggle>
            {form.auto && (
              <div className="grid grid-cols-2 gap-3">
                <Field label={t('dashboards.edit.variables.autoCount')} problem={p('autoCount')}>
                  {(ids) => <TextField {...ids} inputMode="numeric" value={form.autoCount} onChange={(e) => update({ autoCount: e.target.value })} className="w-full min-w-0" />}
                </Field>
                <Field label={t('dashboards.edit.variables.autoMin')}>
                  {(ids) => <TextField {...ids} value={form.autoMin} onChange={(e) => update({ autoMin: e.target.value })} className="w-full min-w-0" />}
                </Field>
              </div>
            )}
          </div>
        )}
        {(form.kind === 'textbox' || form.kind === 'constant') && (
          <Field label={form.kind === 'textbox' ? t('dashboards.edit.variables.defaultValue') : t('dashboards.edit.variables.value')}>
            {(ids) => <TextField {...ids} value={form.value} onChange={(e) => update({ value: e.target.value })} className="w-full min-w-0" data-testid="variable-value" />}
          </Field>
        )}
        {form.kind === 'date' && (
          <>
            <Field label={t('dashboards.edit.variables.dateDay')} problem={p('value')} hint={t('dashboards.edit.variables.dateDayHint')}>
              {(ids) => <DateTextInput id={ids.id} ariaDescribedBy={ids['aria-describedby']} ariaInvalid={!!ids['aria-invalid']} value={form.value} onChange={(value) => update({ value: value.trim() })} testId="variable-date-day" />}
            </Field>
            <Field label={t('dashboards.edit.variables.dateFormat')} hint={t('dashboards.edit.variables.dateFormatHint')}>
              {(ids) => <TextField {...ids} value={form.dateFormat} placeholder="YYYY-MM-DD" onChange={(e) => update({ dateFormat: e.target.value })} className="w-full min-w-0" data-testid="variable-date-format" />}
            </Field>
            <Field label={t('dashboards.edit.variables.dateZone')} problem={p('dateZone')} hint={t('dashboards.edit.variables.dateZoneHint')}>
              {(ids) => <TextField {...ids} value={form.dateZone} placeholder="Asia/Seoul" onChange={(e) => update({ dateZone: e.target.value })} className="w-full min-w-0" data-testid="variable-date-zone" />}
            </Field>
          </>
        )}
        {form.kind === 'cluster' && <p className="text-xs text-fg-neutral-muted">{t('dashboards.edit.variables.clusterHint')}</p>}
        {form.kind === 'cluster' && cluster === '*' && <Toggle on={form.multi} onChange={(on) => update({ multi: on })} testId="variable-multi">{t('dashboards.edit.variables.multi')}</Toggle>}

        {choices && (
          <div className="flex flex-col gap-2">
            <Toggle on={form.multi} onChange={(on) => update({ multi: on })} testId="variable-multi">{t('dashboards.edit.variables.multi')}</Toggle>
            <Toggle on={form.includeAll} onChange={(on) => update({ includeAll: on })} testId="variable-include-all">{t('dashboards.edit.variables.includeAll')}</Toggle>
            <Toggle on={form.allowCustom} onChange={(on) => update({ allowCustom: on })} testId="variable-allow-custom">{t('dashboards.edit.variables.allowCustom')}</Toggle>
            <Toggle on={form.required} onChange={(on) => update({ required: on })} testId="variable-required">{t('dashboards.edit.variables.required')}</Toggle>
          </div>
        )}

        <Field label={t('dashboards.edit.variables.name')} problem={p('name')} hint={nameTyped ? t('dashboards.edit.variables.nameHint') : t('dashboards.edit.variables.nameFollows')}>
          {(ids) => <TextField {...ids} value={form.name} onChange={(e) => { setNameTyped(true); update({ name: e.target.value }) }} mono className="w-full min-w-0" data-testid="variable-name" />}
        </Field>

        <Accordion title={t('dashboards.edit.variables.more')} data-testid="variable-more">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <Divider className="col-span-full" />
            <Field label={t('dashboards.edit.variables.label')} hint={t('dashboards.edit.variables.labelAuto')}>
              {(ids) => <TextField {...ids} value={form.label} placeholder={form.name} onChange={(e) => update({ label: e.target.value })} className="w-full min-w-0" />}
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
                    {(ids) => <Textarea mono {...ids} rows={2} value={form.expr} onChange={(e) => { setExprTyped(true); update({ expr: e.target.value }) }} className="w-full min-w-0" spellCheck={false} data-testid="variable-expr" />}
                  </Field>
                )}
                <Field label={t('dashboards.edit.variables.regex')} hint={t('dashboards.edit.variables.regexHint')}>
                  {(ids) => <TextField {...ids} value={form.regex} onChange={(e) => update({ regex: e.target.value })} mono className="w-full min-w-0" placeholder="/(.*)/" />}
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
                {(ids) => <TextField {...ids} value={form.allValue} onChange={(e) => update({ allValue: e.target.value })} mono className="w-full min-w-0" placeholder=".*" />}
              </Field>
            )}
          </div>
        </Accordion>

        {library && !link && LIBRARY_VARIABLE_KINDS.includes(form.kind) && (
          <div className="flex flex-col gap-2" data-testid="variable-save-as">
            <Field label={t('dashboards.library.visibility')} hint={cluster === '*' && visibility === 'shared' ? t('dashboards.libraryVariables.everyCluster') : undefined}>
              {(ids) => (
                <FieldSelect
                  ids={ids}
                  value={visibility}
                  onChange={(v) => setVisibility(v as LibraryVisibility)}
                  options={[{ value: 'shared', label: t('dashboards.library.shared') }, { value: 'private', label: t('dashboards.library.private') }]}
                  testId="variable-library-visibility"
                />
              )}
            </Field>
            <div>
              <ActionButton size="xsmall" onClick={() => void saveAs()} loading={busy} disabled={busy} data-testid="variable-save-as-library">{t('dashboards.libraryVariables.saveAs')}</ActionButton>
            </div>
          </div>
        )}
      </fieldset>
    </Dialog>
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
