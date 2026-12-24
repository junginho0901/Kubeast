import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { TextField } from '@/components/ui/TextField'
import { api } from '@/services/api'
import type { PanelForm } from '../draft'
import { FieldSelect, Segmented, Toggle } from '../controls'
import { Field } from '../fields'
import { TagInput } from '@/components/ui/TagInput'
import { alertListOptions, annoListOptions, dashListOptions, GRAPH_EDGES_MAX, GRAPH_FAIL_CRIT_DEFAULT, GRAPH_LATENCY_CRIT_DEFAULT, issuesOptions, LIST_ITEMS_MAX, nodeGraphOptions, optionsFromText, withOptions } from '../../panels/listKinds'
import { dashLinkOptions } from '../../panels/dashListLink'
import type { Panel } from '../../model'

interface Props {
  form: PanelForm
  update: (change: Partial<PanelForm>) => void
  // the dashboard's variable names, which a namespace may be ($name)
  variableNames: string[]
}

const COUNTS = [5, 10, 20, LIST_ITEMS_MAX]

// The options of the four self-reading kinds (panels/listKinds.ts) as choices: counts, states and kinds are picked, not
// typed; a blank text field says what it stands for. Each change writes the panel's options JSON, which the preview
// above draws at once and the advanced text of other kinds would show.
export default function ListKindOptions({ form, update, variableNames }: Props) {
  const { t } = useTranslation()
  const panel = { kind: form.kind, options: optionsFromText(form.options) } as Panel
  const set = (patch: Record<string, unknown>) => update({ options: withOptions(form.options, patch) })
  const counts = (current: number, key: string) => (
    <Segmented label={t('dashboards.lists.edit.count')} value={String(current)} onChange={(v) => set({ [key]: Number(v) })} options={[...new Set([...COUNTS, current])].sort((a, b) => a - b).map((n) => ({ value: String(n), label: String(n) }))} testId="list-count" />
  )

  if (form.kind === 'alertlist') {
    const o = alertListOptions(panel)
    return (
      <div className="flex flex-col gap-3" data-testid="list-options-alertlist">
        {counts(o.maxItems, 'maxItems')}
        <Field label={t('dashboards.lists.edit.alertState')} hint={t('dashboards.lists.edit.alertStateHint')}>
          {() => (
            <Segmented
              label={t('dashboards.lists.edit.alertState')}
              value={o.status}
              onChange={(v) => set({ status: v })}
              options={[
                { value: '', label: t('dashboards.lists.edit.notResolved') },
                { value: 'firing', label: t('dashboards.lists.alerts.status.firing') },
                { value: 'stale', label: t('dashboards.lists.alerts.status.stale'), hint: t('dashboards.lists.edit.staleHint') },
                { value: 'resolved', label: t('dashboards.lists.alerts.status.resolved') },
                { value: 'all', label: t('dashboards.lists.edit.all') },
              ]}
              testId="list-alert-status"
            />
          )}
        </Field>
        <Field label={t('dashboards.lists.edit.alertName')}>
          {(ids) => <TextField size="small" {...ids} type="text" value={o.alertName} placeholder={t('dashboards.lists.edit.anyAlert')} onChange={(e) => set({ alertName: e.target.value })} className="w-full min-w-0" data-testid="list-alert-name" />}
        </Field>
      </div>
    )
  }
  if (form.kind === 'dashlist') {
    const o = dashListOptions(panel)
    const link = dashLinkOptions(panel.options)
    return (
      <div className="flex flex-col gap-3" data-testid="list-options-dashlist">
        {counts(o.maxItems, 'maxItems')}
        <Field label={t('dashboards.lists.edit.search')}>
          {(ids) => <TextField size="small" {...ids} type="text" value={o.query} placeholder={t('dashboards.lists.edit.anyDashboard')} onChange={(e) => set({ query: e.target.value })} className="w-full min-w-0" data-testid="list-dash-query" />}
        </Field>
        <Field label={t('dashboards.lists.edit.tags')}>
          {(ids) => <TagInput {...ids} values={o.tags} onChange={(tags) => set({ tags })} removeLabel={(tag) => t('dashboards.edit.settings.removeTag', { tag })} placeholder={t('dashboards.edit.settings.addTag')} data-testid="list-dash-tags-input" />}
        </Field>
        <Field label={t('dashboards.lists.edit.folder')}>
          {(ids) => <TextField size="small" {...ids} type="text" value={o.folder} placeholder={t('dashboards.lists.edit.anyFolder')} onChange={(e) => set({ folder: e.target.value })} className="w-full min-w-0" data-testid="list-dash-folder" />}
        </Field>
        <Toggle on={link.keepTime} onChange={(on) => set({ keepTime: on || undefined })} testId="list-dash-keep-time">{t('dashboards.lists.edit.keepTime')}</Toggle>
        <Toggle on={link.includeVars} onChange={(on) => set({ includeVars: on || undefined })} testId="list-dash-include-vars">{t('dashboards.lists.edit.includeVars')}</Toggle>
      </div>
    )
  }
  if (form.kind === 'annolist') {
    const o = annoListOptions(panel)
    return (
      <div className="flex flex-col gap-3" data-testid="list-options-annolist">
        {counts(o.limit, 'limit')}
        <Field label={t('dashboards.lists.edit.eventType')}>
          {() => (
            <Segmented
              label={t('dashboards.lists.edit.eventType')}
              value={o.type}
              onChange={(v) => set({ type: v })}
              options={[{ value: '', label: t('dashboards.lists.edit.all') }, { value: 'Warning', label: t('dashboards.lists.annotations.warning') }, { value: 'Normal', label: t('dashboards.lists.annotations.normal') }]}
              testId="list-anno-type"
            />
          )}
        </Field>
        <Toggle on={o.onlyInTimeRange} onChange={(on) => set({ onlyInTimeRange: on || undefined })} hint={t('dashboards.lists.edit.onlyInRangeHint')} testId="list-anno-range">{t('dashboards.lists.edit.onlyInRange')}</Toggle>
        <Toggle on={o.showRollouts} onChange={(on) => set({ showRollouts: on ? undefined : false })} testId="list-anno-rollouts">{t('dashboards.lists.edit.rollouts')}</Toggle>
        <div className="grid grid-cols-2 gap-3">
          <Field label={t('dashboards.lists.edit.navigateBefore')} hint={t('dashboards.lists.edit.navigateHint')}>
            {(ids) => <TextField size="small" {...ids} type="text" value={typeof panel.options?.navigateBefore === 'string' ? panel.options.navigateBefore : ''} placeholder={t('dashboards.edit.wb.autoValue', { value: '10m' })} onChange={(e) => set({ navigateBefore: e.target.value.trim() })} className="w-full min-w-0" data-testid="list-anno-before" />}
          </Field>
          <Field label={t('dashboards.lists.edit.navigateAfter')}>
            {(ids) => <TextField size="small" {...ids} type="text" value={typeof panel.options?.navigateAfter === 'string' ? panel.options.navigateAfter : ''} placeholder={t('dashboards.edit.wb.autoValue', { value: '10m' })} onChange={(e) => set({ navigateAfter: e.target.value.trim() })} className="w-full min-w-0" data-testid="list-anno-after" />}
          </Field>
        </div>
      </div>
    )
  }
  if (form.kind === 'issues') {
    const o = issuesOptions(panel)
    return (
      <div className="flex flex-col gap-3" data-testid="list-options-issues">
        {counts(o.maxItems, 'maxItems')}
        <Field label={t('dashboards.lists.edit.severity')}>
          {() => (
            <Segmented
              label={t('dashboards.lists.edit.severity')}
              value={o.severity}
              onChange={(v) => set({ severity: v })}
              options={[{ value: '', label: t('dashboards.lists.edit.all') }, ...(['critical', 'warning', 'info'] as const).map((s) => ({ value: s, label: t(`dashboards.lists.issues.severity.${s}`) }))]}
              testId="list-issues-severity"
            />
          )}
        </Field>
        <Field label={t('dashboards.lists.edit.namespace')}>
          {(ids) => <TextField size="small" {...ids} type="text" value={o.namespace} placeholder={t('dashboards.lists.edit.anyNamespace')} onChange={(e) => set({ namespace: e.target.value })} className="w-full min-w-0" data-testid="list-issues-namespace" />}
        </Field>
      </div>
    )
  }
  return <GraphOptions form={form} set={set} variableNames={variableNames} panel={panel} />
}

function GraphOptions({ form, set, variableNames, panel }: { form: PanelForm; set: (patch: Record<string, unknown>) => void; variableNames: string[]; panel: Panel }) {
  const { t } = useTranslation()
  const o = nodeGraphOptions(panel)
  // the namespaces of the console's selected cluster (the editor reads no other cluster's list), asked only for this kind
  const namespaces = useQuery({ queryKey: ['dashboards', 'edit', 'namespaces'], queryFn: () => api.getNamespaces(), enabled: form.kind === 'nodeGraph', staleTime: 60_000, retry: false })
  const names = [...new Set([...(namespaces.data ?? []).map((n) => n.name), ...variableNames.map((v) => `$${v}`), o.namespace].filter(Boolean))]
  return (
    <div className="flex flex-col gap-3" data-testid="list-options-nodegraph">
      <Field label={t('dashboards.lists.edit.namespace')} hint={namespaces.isError ? t('dashboards.lists.edit.namespacesFailed') : t('dashboards.lists.edit.namespaceHint')}>
        {(ids) => <FieldSelect size="small" ids={ids} value={o.namespace} onChange={(v) => set({ namespace: v })} options={[{ value: '', label: t('dashboards.lists.edit.pickNamespace') }, ...names.map((n) => ({ value: n, label: n }))]} testId="list-graph-namespace" />}
      </Field>
      <Toggle on={o.errorsOnly} onChange={(on) => set({ errorsOnly: on || undefined })} hint={t('dashboards.lists.edit.errorsOnlyHint')} testId="list-graph-errors">{t('dashboards.lists.edit.errorsOnly')}</Toggle>
      <Field label={t('dashboards.lists.edit.unit')} hint={t('dashboards.lists.edit.unitHint')}>
        {() => (
          <Segmented
            label={t('dashboards.lists.edit.unit')}
            value={o.unit}
            onChange={(v) => set({ unit: v === 'workload' ? undefined : v })}
            options={[{ value: 'workload', label: t('dashboards.lists.edit.unitWorkload') }, { value: 'service', label: t('dashboards.lists.edit.unitService') }, { value: 'namespace', label: t('dashboards.lists.edit.unitNamespace') }]}
            testId="list-graph-unit"
          />
        )}
      </Field>
      <Field label={t('dashboards.lists.edit.colourBy')}>
        {() => (
          <Segmented
            label={t('dashboards.lists.edit.colourBy')}
            value={o.colourBy}
            onChange={(v) => set({ colourBy: v === 'failure' ? undefined : v })}
            options={[{ value: 'failure', label: t('dashboards.lists.edit.colourFailure') }, { value: 'latency', label: t('dashboards.lists.edit.colourLatency') }]}
            testId="list-graph-colour"
          />
        )}
      </Field>
      {o.colourBy === 'failure' ? (
        <Field label={t('dashboards.lists.edit.failCrit')}>
          {(ids) => <TextField size="small" {...ids} type="number" min={0.1} max={100} step={0.5} value={o.failCritPercent} onChange={(e) => set({ failCritPercent: e.target.value === '' || Number(e.target.value) === GRAPH_FAIL_CRIT_DEFAULT ? undefined : Number(e.target.value) })} className="w-full min-w-0" data-testid="list-graph-fail-crit" />}
        </Field>
      ) : (
        <Field label={t('dashboards.lists.edit.latencyCrit')}>
          {(ids) => <TextField size="small" {...ids} type="number" min={1} step={50} value={o.latencyCritMs} onChange={(e) => set({ latencyCritMs: e.target.value === '' || Number(e.target.value) === GRAPH_LATENCY_CRIT_DEFAULT ? undefined : Number(e.target.value) })} className="w-full min-w-0" data-testid="list-graph-latency-crit" />}
        </Field>
      )}
      <Field label={t('dashboards.lists.edit.maxNodes')}>
        {(ids) => <TextField size="small" {...ids} type="number" min={1} max={GRAPH_EDGES_MAX} step={1} value={o.maxNodes} onChange={(e) => set({ maxNodes: e.target.value === '' || Number(e.target.value) >= GRAPH_EDGES_MAX ? undefined : Number(e.target.value) })} className="w-full min-w-0" data-testid="list-graph-max-nodes" />}
      </Field>
    </div>
  )
}
