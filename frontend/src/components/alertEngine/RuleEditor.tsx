import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import EventFields from '@/components/alertEngine/EventFields'
import { changedByOther, clustersLeft, emptyForm, eventsForbidden, fieldsOf, formOfRule, linesOfError, parsePairs, warningOf, withKind, WRITE_PERMISSION, type RuleForm } from '@/components/alertEngine/model'
import { SaveFailure } from '@/components/SaveFailure'
import { ActionButton } from '@/components/ui/ActionButton'
import { Callout } from '@/components/ui/Callout'
import { Checkbox } from '@/components/ui/Checkbox'
import { Chip, ChipGroup } from '@/components/ui/Chip'
import { Dialog } from '@/components/ui/Dialog'
import { Field, Fieldset } from '@/components/ui/Field'
import Select from '@/components/ui/Select'
import { TextField, Textarea } from '@/components/ui/TextField'
import { useClusterList } from '@/hooks/useAccessibleClusterSelection'
import { clusterLabel } from '@/hooks/useKnownClusters'
import { usePermission } from '@/hooks/usePermission'
import { alertEngineApi, type EngineRule, type RuleLine, type RulePreview } from '@/services/api/alertEngine'
import { useConfirm } from '@/services/confirm'
import { failureText } from '@/utils/failureText'

const NO_DATA = ['ok', 'nodata', 'alerting', 'keep_last']
const ON_ERROR = ['ok', 'error', 'alerting', 'keep_last']
const SEVERITIES = ['critical', 'warning', 'info']
// the server takes no more in one save
const MAX_CLUSTERS = 50

interface Props {
  // the rule to change; left out, a new one
  rule?: EngineRule
  // what a new rule starts with
  initial?: Partial<RuleForm>
  // the cluster a new rule starts with
  cluster: string
  onClose: () => void
}

// The engine's rule window: a metric or an event rule, a try of it on one cluster, and the save, into several clusters
// for a new one. Each cluster answers for itself; a failed line stays chosen and the made ones are not sent again.
export default function RuleEditor({ rule, initial, cluster, onClose }: Props) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const confirm = useConfirm()
  const { has, namespacesOn } = usePermission()
  const clusters = useClusterList()
  // a grant limited to namespaces writes no rule
  const writes = (id: string) => has(WRITE_PERMISSION, id) && !namespacesOn(id)
  const writable = (clusters.data ?? []).filter((c) => writes(c.id))
  const [form, setForm] = useState<RuleForm>(() => (rule ? formOfRule(rule) : { ...emptyForm(), ...initial }))
  const [chosen, setChosen] = useState<string[]>(() => (rule ? [rule.cluster_id] : cluster && writes(cluster) ? [cluster] : []))
  const [preview, setPreview] = useState<{ for: string; value: RulePreview } | null>(null)
  const [busy, setBusy] = useState<'' | 'preview' | 'save'>('')
  const [failed, setFailed] = useState('')
  const [lines, setLines] = useState<RuleLine[]>([])
  const [saved, setSaved] = useState<string[] | null>(null)
  const set = (patch: Partial<RuleForm>) => { setForm((f) => ({ ...f, ...patch })); setFailed('') }

  const fields = fieldsOf(form)
  const stamp = JSON.stringify([chosen[0], fields])
  const badLines = [...parsePairs(form.labels).bad, ...parsePairs(form.annotations).bad]
  const complete = !!fields.name && (form.kind === 'event' || !!fields.expr) && chosen.length > 0 && badLines.length === 0
  const words = (e: unknown) => {
    if (eventsForbidden(e)) return t('alertEngine.edit.eventsForbidden')
    return changedByOther(e) ? `${failureText(e)}. ${t('alertEngine.edit.changed')}` : failureText(e)
  }
  // a rule that keeps its name is warned of nothing about that name
  const worth = (warnings: string[]) => (rule && rule.name === fields.name ? warnings.filter((w) => !w.startsWith('same_name')) : warnings)
  const warningText = (code: string) => {
    const w = warningOf(code)
    return 'text' in w ? w.text : t(w.key, w.values)
  }

  const tryIt = async () => {
    const value = await alertEngineApi.previewRule(chosen[0], fields)
    setPreview({ for: stamp, value })
    return value
  }
  const press = async () => {
    setBusy('preview')
    setFailed('')
    try {
      await tryIt()
    } catch (e) {
      setFailed(words(e))
    } finally {
      setBusy('')
    }
  }

  // warnings are shown, and asked about, before anything is written
  const goOn = async (): Promise<boolean> => {
    let warnings: string[]
    try {
      warnings = worth((preview?.for === stamp ? preview.value : await tryIt()).warnings ?? [])
    } catch (e) {
      return confirm({ title: t('alertEngine.edit.previewFailedTitle'), message: t('alertEngine.edit.previewFailed', { reason: words(e) }), confirmLabel: t('alertEngine.edit.saveAnyway') })
    }
    if (!warnings.length) return true
    return confirm({ title: t('alertEngine.edit.warningsTitle'), message: warnings.map(warningText).join('\n'), confirmLabel: t('alertEngine.edit.saveAnyway') })
  }

  const save = async () => {
    if (!complete || busy) return
    setBusy('save')
    setFailed('')
    try {
      // a rule that stays off asks its cluster nothing
      if (form.enabled && !(await goOn())) return
      if (rule) {
        const answer = await alertEngineApi.updateRule(rule, fields)
        const told = worth(answer.warnings ?? [])
        if (!told.length) return onClose()
        setSaved(told)
      } else {
        let results: RuleLine[]
        try {
          results = await alertEngineApi.createRule(chosen, fields)
        } catch (e) {
          const answered = linesOfError(e)
          if (!answered) throw e
          results = answered
        }
        setLines((before) => [...before.filter((b) => !results.some((r) => r.cluster_id === b.cluster_id)), ...results])
        const left = clustersLeft(results)
        if (!left.length && !results.some((r) => r.warnings?.length)) return onClose()
        setChosen(left)
      }
    } catch (e) {
      setFailed(words(e))
    } finally {
      setBusy('')
      void queryClient.invalidateQueries({ queryKey: ['alert-engine'] })
    }
  }

  const number = (label: string, key: 'forS' | 'keepFiringForS' | 'intervalS', min: number) => (
    <Field label={label} className="w-44">
      {(ids) => <TextField {...ids} size="small" type="number" min={min} value={form[key]} onChange={(e) => set({ [key]: Number(e.target.value) })} data-testid={`engine-${key}`} />}
    </Field>
  )

  return (
    <Dialog
      size="lg"
      body="scroll"
      title={rule ? t('alertEngine.edit.title') : t('alertEngine.rules.new')}
      onClose={onClose}
      busy={busy === 'save'}
      closeOnOverlayClick={false}
      testId="engine-rule-editor"
      footerStart={failed ? <SaveFailure text={failed} /> : undefined}
      footer={(
        <>
          <ActionButton size="small" className="hit-area-40" onClick={onClose} disabled={busy === 'save'}>{t('alertEngine.close')}</ActionButton>
          <ActionButton size="small" loading={busy === 'preview'} onClick={() => void press()} disabled={!complete || !!busy} data-testid="engine-rule-preview">{t('alertEngine.edit.preview')}</ActionButton>
          <ActionButton size="small" variant="brandSolid" loading={busy === 'save'} onClick={() => void save()} disabled={!complete || !!busy || saved !== null} data-testid="engine-rule-save">{t('alertEngine.save')}</ActionButton>
        </>
      )}
    >
      <div className="flex flex-col gap-3 pb-2 text-sm">
        <p className="text-xs text-fg-neutral-muted">{t('alertEngine.edit.where')}</p>
        {!rule && (
          <Fieldset label={t('alertEngine.edit.kind')}>
            <ChipGroup selection="radio">
              {(['metric', 'event'] as const).map((k) => <Chip key={k} size="tiny" selected={form.kind === k} onClick={() => set(withKind(form, k))} data-testid={`engine-kind-${k}`}>{t(`alertEngine.kind.${k}`)}</Chip>)}
            </ChipGroup>
          </Fieldset>
        )}
        {!rule && (
          <Fieldset label={t('alertEngine.edit.clusters')} hint={!writable.length ? t('alertEngine.edit.noCluster', { permission: WRITE_PERMISSION }) : writable.length > MAX_CLUSTERS ? t('alertEngine.edit.atMost', { count: MAX_CLUSTERS }) : undefined}>
            <div className="flex max-h-32 flex-wrap gap-x-4 gap-y-1 overflow-y-auto">
              {writable.map((c) => (
                <Checkbox key={c.id} checked={chosen.includes(c.id)} disabled={chosen.length >= MAX_CLUSTERS && !chosen.includes(c.id)} onCheckedChange={(on) => setChosen((all) => (on ? [...all, c.id] : all.filter((id) => id !== c.id)))} label={c.display_name || c.id} data-testid={`engine-cluster-${c.id}`} />
              ))}
            </div>
          </Fieldset>
        )}
        {rule && <p className="text-xs text-fg-neutral-muted">{t('alertEngine.edit.cluster', { cluster: clusterLabel(clusters.data, rule.cluster_id) })}</p>}
        <Field label={t('alertEngine.edit.name')}>
          {(ids) => <TextField {...ids} size="small" value={form.name} maxLength={200} onChange={(e) => set({ name: e.target.value })} data-testid="engine-rule-name" />}
        </Field>
        {form.kind === 'metric' ? (
          <>
            <Field label={t('alertEngine.edit.expr')} hint={t('alertEngine.edit.exprHint')}>
              {(ids) => <Textarea {...ids} size="small" mono rows={3} value={form.expr} onChange={(e) => set({ expr: e.target.value })} data-testid="engine-rule-expr" />}
            </Field>
            <Field label={t('alertEngine.edit.store')} hint={t('alertEngine.edit.storeHint')} className="w-64">
              {(ids) => <TextField {...ids} size="small" value={form.storeName} onChange={(e) => set({ storeName: e.target.value })} />}
            </Field>
          </>
        ) : <EventFields form={form} set={set} />}
        <div className="flex flex-wrap items-start gap-3">
          {number(t('alertEngine.edit.for'), 'forS', 0)}
          {number(t('alertEngine.edit.keepFiring'), 'keepFiringForS', 0)}
          {number(t('alertEngine.edit.interval'), 'intervalS', 60)}
        </div>
        <Fieldset label={t('alertEngine.edit.severity')}>
          <ChipGroup>
            {SEVERITIES.map((s) => <Chip key={s} size="tiny" selected={form.severity === s} onClick={() => set({ severity: form.severity === s ? '' : s })}>{s}</Chip>)}
          </ChipGroup>
        </Fieldset>
        <div className="grid gap-3 sm:grid-cols-2">
          {(['labels', 'annotations'] as const).map((key) => (
            <Field key={key} label={t(`alertEngine.edit.${key}`)} hint={t('alertEngine.edit.pairsHint')} problem={parsePairs(form[key]).bad.length ? t('alertEngine.edit.badLine', { line: parsePairs(form[key]).bad[0] }) : undefined}>
              {(ids) => <Textarea {...ids} size="small" mono rows={2} value={form[key]} onChange={(e) => set({ [key]: e.target.value })} data-testid={`engine-${key}`} />}
            </Field>
          ))}
        </div>
        <div className="flex flex-wrap items-start gap-3">
          {form.kind === 'metric' && (
            <div className="w-64">
              <Select size="small" label={t('alertEngine.edit.noData')} value={form.noData} onChange={(noData) => set({ noData })} options={NO_DATA.map((v) => ({ value: v, label: t(`alertEngine.noData.${v}`) }))} />
            </div>
          )}
          <div className="w-64">
            <Select size="small" label={t('alertEngine.edit.onError')} value={form.error} onChange={(error) => set({ error })} options={ON_ERROR.map((v) => ({ value: v, label: t(`alertEngine.onError.${v}`) }))} />
          </div>
        </div>
        <Checkbox checked={form.enabled} onCheckedChange={(enabled) => set({ enabled })} label={t('alertEngine.edit.enabled')} />
        {preview && preview.for === stamp && (
          <Callout tone={preview.value.warnings?.length ? 'warning' : 'neutral'} data-testid="engine-rule-preview-result">
            <p>{form.kind === 'event'
              ? t('alertEngine.edit.previewEvents', { events: preview.value.events ?? 0, series: preview.value.series, cluster: clusterLabel(clusters.data, chosen[0]) })
              : t('alertEngine.edit.previewResult', { series: preview.value.series, store: preview.value.store_name, cluster: clusterLabel(clusters.data, chosen[0]) })}</p>
            {preview.value.warnings?.map((w) => <p key={w}>{warningText(w)}</p>)}
          </Callout>
        )}
        {saved && (
          <Callout tone="warning">
            <p>{t('alertEngine.edit.savedWithWarnings')}</p>
            {saved.map((w) => <p key={w}>{warningText(w)}</p>)}
          </Callout>
        )}
        {lines.length > 0 && (
          <ul className="list-none" data-testid="engine-rule-results">
            {lines.map((l) => (
              <li key={l.cluster_id} className={l.status === 'failed' ? 'text-fg-critical' : 'text-fg-neutral'}>
                {clusterLabel(clusters.data, l.cluster_id)}: {l.status === 'created' ? t('alertEngine.edit.made') : t('alertEngine.edit.notMade', { reason: l.code === 'events_forbidden' ? t('alertEngine.edit.eventsForbidden') : l.detail || l.code })}
                {l.warnings?.map((w) => <span key={w} className="block text-fg-warning-contrast">{warningText(w)}</span>)}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Dialog>
  )
}
