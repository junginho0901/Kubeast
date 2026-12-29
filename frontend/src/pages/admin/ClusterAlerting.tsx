import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ActionButton } from '@/components/ui/ActionButton'
import { Dialog } from '@/components/ui/Dialog'
import { Field } from '@/components/ui/Field'
import { LoadingSection } from '@/components/ui/LoadingSection'
import { ResultSection } from '@/components/ui/ResultSection'
import Select from '@/components/ui/Select'
import { TextField } from '@/components/ui/TextField'
import { SaveFailure } from '@/components/SaveFailure'
import { clusterAlertingApi, type ClusterAlertingSettings } from '@/services/api/clusterAlerting'
import { clusterStoresApi } from '@/services/api/clusterStores'
import type { ClusterMeta } from '@/services/api/clusters'
import { announceDone } from '@/services/createdNoticeStore'
import { failureText } from '@/utils/failureText'
import {
  AM_TARGETS, AM_TARGET_TEXT, FIELD_TEXT, WRITE_TARGETS, WRITE_TARGET_TEXT, alertingBody, alertingKey, alertingChanged, changedElsewhere, fieldProblem,
  keepTyped, type AlertingField, type FieldProblem,
} from './clusterAlertingForm'

// The field values of the person who has the window open, over what was read as `saved`.
interface Draft {
  saved: ClusterAlertingSettings
  form: ClusterAlertingSettings
}

// Admin → Data sources → one cluster: where Kubeast writes its alert rules and receivers. Without canEdit the same
// window only shows them. One Dialog from the first read to the close, so the focus goes back to what opened it.
export default function ClusterAlerting({ cluster, canEdit, onClose }: { cluster: ClusterMeta; canEdit: boolean; onClose: () => void }) {
  const { t } = useTranslation()
  const tr = (k: string, d: string, opts?: Record<string, unknown>) => t(k, { defaultValue: d, ...opts })
  const queryClient = useQueryClient()
  // read anew as the window opens (the save is made over this version). The table behind reads the same key, so what
  // is typed lives in `draft`: a later read of the key never changes it, the person's own Read again does.
  const read = useQuery({
    queryKey: alertingKey(cluster.id), queryFn: () => clusterAlertingApi.get(cluster.id),
    staleTime: 0, refetchOnWindowFocus: false, refetchOnReconnect: false,
  })
  const [draft, setDraft] = useState<Draft | null>(null)
  if (!draft && read.data && read.isFetchedAfterMount && !read.isError) setDraft({ saved: read.data, form: read.data })
  const [problem, setProblem] = useState<FieldProblem | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [stale, setStale] = useState(false)
  const [rereading, setRereading] = useState(false)
  // the fields both the person and whoever saved first changed: they keep the person's value and say the saved one
  const [clashed, setClashed] = useState<AlertingField[]>([])

  // the Mimir store is chosen among the cluster's metrics stores; the field is there for Mimir, or for a value already stored
  const needsStore = !!draft && (draft.form.am_target === 'mimir' || draft.saved.ruler_store !== '')
  const stores = useQuery({ queryKey: ['cluster-stores', cluster.id], queryFn: () => clusterStoresApi.list(cluster.id), enabled: needsStore })
  const metricsStores = (stores.data?.items ?? []).filter((s) => s.signal === 'metrics')
  // a store the form does not show is not sent
  const bodyOf = (d: Draft) => alertingBody({ ...d.form, ruler_store: needsStore ? d.form.ruler_store : '' })

  const set = (k: AlertingField, v: string) => {
    setDraft((d) => d && { ...d, form: { ...d.form, [k]: v } })
    setProblem((p) => (p && (p.field === k || (k.startsWith('rule_label_') && p.field.startsWith('rule_label_'))) ? null : p))
  }
  const save = useMutation({
    mutationFn: (body: ClusterAlertingSettings) => clusterAlertingApi.put(cluster.id, body),
    onSuccess: (stored) => {
      queryClient.setQueryData(alertingKey(cluster.id), stored)
      // /cluster/features carries these settings (alerting.clusters)
      void queryClient.invalidateQueries({ queryKey: ['cluster-features', cluster.id] })
      announceDone(window.location.pathname, 'dataSources.window.saved', 'Saved the alerting targets of {{name}}', { name: cluster.display_name })
      onClose()
    },
    onError: (e, body) => {
      if (changedElsewhere(e)) return setStale(true)
      const named = fieldProblem(e, body)
      if (named) setProblem(named)
      else setError(failureText(e))
    },
  })
  const readAgain = async (keep: boolean) => {
    if (!draft) return
    setRereading(true)
    setError(null)
    const next = await read.refetch()
    setRereading(false)
    // not read: what is typed stays, and the two buttons with it
    if (next.isError || !next.data) return setError(failureText(next.error))
    const merged = keep ? keepTyped(draft.saved, draft.form, next.data) : { form: next.data, clashed: [] }
    const now = next.data
    setDraft({ saved: now, form: merged.form })
    // a field said before stays said while it still differs from what is saved
    setClashed((was) => (keep ? [...new Set([...was.filter((k) => merged.form[k] !== now[k]), ...merged.clashed])] : []))
    setProblem(null)
    setStale(false)
  }

  const form = draft?.form
  const dirty = !!draft && alertingChanged(bodyOf(draft), draft.saved)
  const busy = save.isPending || rereading
  const said = (k: AlertingField) => (problem?.field === k ? tr(...problem.words) : undefined)
  const savedValue = (k: AlertingField) => {
    const v = draft?.saved[k] ?? ''
    if (k === 'write_target' && WRITE_TARGET_TEXT[v]) return tr(...WRITE_TARGET_TEXT[v])
    if (k === 'am_target' && AM_TARGET_TEXT[v]) return tr(...AM_TARGET_TEXT[v])
    return v || tr('dataSources.window.empty', '(empty)')
  }
  const note = (k: AlertingField, hint?: string) => (clashed.includes(k)
    ? tr('dataSources.window.clashed', 'Saved by someone else: {{value}}. Saving writes yours.', { value: savedValue(k) })
    : hint)

  const text = (k: TextKey, label: string, hint?: string) => form && (
    <Field className="mt-3" label={label} hint={note(k, hint)} problem={said(k)} announce>
      {(ids) => <TextField {...ids} data-testid={`alerting-${k}`} value={form[k]} readOnly={!canEdit || rereading} autoComplete="off" spellCheck={false} onChange={(e) => set(k, e.target.value)} className="w-full" />}
    </Field>
  )
  const choice = (k: AlertingField, label: string, options: { value: string; label: string }[], hint?: string) => form && (
    <Field className="mt-3" label={label} hint={note(k, hint)} problem={said(k)} announce>
      {(ids) => (
        <Select
          id={ids.id}
          ariaLabel={label}
          ariaDescribedBy={ids['aria-describedby']}
          ariaInvalid={ids['aria-invalid']}
          testId={`alerting-${k}`}
          placement="auto"
          wrap
          disabled={!canEdit || rereading}
          value={form[k]}
          onChange={(v) => set(k, v)}
          options={options}
        />
      )}
    </Field>
  )

  return (
    <Dialog
      title={tr('dataSources.window.title', 'Alerting targets of {{name}}', { name: cluster.display_name })}
      subtitle={canEdit ? tr('dataSources.window.subtitle', 'Where Kubeast writes the alert rules of this cluster.') : tr('dataSources.window.readOnly', 'You can read these settings. Changing them needs the permission to edit clusters.')}
      size="md"
      body="scroll"
      busy={save.isPending}
      closeOnOverlayClick={!dirty}
      onClose={onClose}
      testId="cluster-alerting"
      footerStart={draft && error ? <SaveFailure text={error} /> : undefined}
      footer={draft && canEdit ? (
        <>
          <ActionButton size="small" className="hit-area-40" onClick={onClose} disabled={save.isPending}>{tr('common.cancel', 'Cancel')}</ActionButton>
          <ActionButton
            size="small"
            variant="brandSolid"
            data-testid="alerting-save"
            onClick={() => { setError(null); setProblem(null); save.mutate(bodyOf(draft)) }}
            disabled={!dirty || stale || busy}
            loading={save.isPending}
          >
            {tr('common.save', 'Save')}
          </ActionButton>
        </>
      ) : <ActionButton size="small" className="hit-area-40" onClick={onClose}>{tr('common.close', 'Close')}</ActionButton>}
    >
      {!draft ? (read.isError
        ? <ResultSection tone="critical" title={failureText(read.error)} action={<ActionButton size="small" onClick={() => void read.refetch()}>{tr('common.retry', 'Retry')}</ActionButton>} />
        : <LoadingSection label={tr('common.loading', 'Loading…')} />
      ) : (
        <>
          {stale && (
            <div role="alert" data-testid="alerting-stale" className="flex flex-col gap-2 text-sm text-fg-warning-contrast">
              <p>{tr('dataSources.window.stale', 'Someone else saved these settings first, so yours were not saved.')}</p>
              <div className="flex flex-wrap gap-2">
                <ActionButton size="xsmall" data-testid="alerting-read-keep" disabled={rereading} onClick={() => void readAgain(true)}>{tr('dataSources.window.readKeep', 'Read again and keep my changes')}</ActionButton>
                <ActionButton size="xsmall" data-testid="alerting-read-drop" disabled={rereading} onClick={() => void readAgain(false)}>{tr('dataSources.window.readDrop', 'Read again and drop my changes')}</ActionButton>
              </div>
            </div>
          )}
          {clashed.length > 0 && (
            <p role="status" data-testid="alerting-clashed" className="text-sm text-fg-warning-contrast">
              {tr('dataSources.window.clashedList', 'Also changed by someone else: {{names}}. Saving writes yours.', { names: clashed.map((k) => tr(...FIELD_TEXT[k])).join(', ') })}
            </p>
          )}
          {choice('write_target', tr(...FIELD_TEXT.write_target), WRITE_TARGETS.map((v) => ({ value: v, label: tr(...WRITE_TARGET_TEXT[v]) })))}
          {text('rule_namespace', tr(...FIELD_TEXT.rule_namespace), tr('dataSources.field.ruleNamespaceHint', "Leave empty to use the namespace of the cluster's Prometheus, where one can be told."))}
          {text('rule_label_key', tr(...FIELD_TEXT.rule_label_key), tr('dataSources.field.ruleLabelHint', 'A label your Prometheus selects rules by. Leave both empty to use what its Prometheus resource selects, where one can be told.'))}
          {text('rule_label_value', tr(...FIELD_TEXT.rule_label_value))}
          {choice('am_target', tr(...FIELD_TEXT.am_target), AM_TARGETS.map((v) => ({ value: v, label: tr(...AM_TARGET_TEXT[v]) })), tr('dataSources.field.amTargetHint', 'Kubeast writes receivers only where this is AlertmanagerConfig. Mimir Alertmanager is stored and not used yet.'))}
          {text('am_namespace', tr(...FIELD_TEXT.am_namespace))}
          {needsStore && form && choice('ruler_store', tr(...FIELD_TEXT.ruler_store), [
            { value: '', label: tr('dataSources.field.rulerStoreNone', 'None') },
            ...metricsStores.map((s) => ({ value: s.name, label: s.display_name || s.name })),
            ...(form.ruler_store && !metricsStores.some((s) => s.name === form.ruler_store) ? [{ value: form.ruler_store, label: form.ruler_store }] : []),
          ])}
          {needsStore && stores.isError && <p className="mt-1 text-sm text-fg-critical break-words">{failureText(stores.error)}</p>}
        </>
      )}
    </Dialog>
  )
}

type TextKey = Exclude<AlertingField, 'write_target' | 'am_target' | 'ruler_store'>
