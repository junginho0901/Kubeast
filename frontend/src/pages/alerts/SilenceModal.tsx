import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { BellOff, Plus, X } from '@/components/ui/icons'

import { api } from '@/services/api'
import { SaveFailure } from '@/components/SaveFailure'
import { announceCreated, clearCreated } from '@/services/createdNoticeStore'
import { failureText } from '@/utils/failureText'
import type { SilenceMatcher, SilencePreview } from '@/services/api/alertInbox'
import { ActionButton } from '@/components/ui/ActionButton'
import { Dialog } from '@/components/ui/Dialog'
import { Field } from '@/components/ui/Field'
import { IconButton } from '@/components/ui/IconButton'
import { LinkButton } from '@/components/ui/LinkButton'
import Select from '@/components/ui/Select'
import { TextField } from '@/components/ui/TextField'
import { usePagination } from '@/components/resource-detail/usePagination'
import { previewAnswers, storeCut } from '@/utils/alertInbox'

// A silence in the cluster's alert store (features.alertStore.silences, resource.alert.silence): label conditions,
// how long, why. The server adds the cluster's own condition, so the conditions here never need it; what the silence
// would mute now is shown before it is made. Making it is audited server-side (alert.silence.create).

type Op = '=' | '!=' | '=~' | '!~'
interface Row { name: string; op: Op; value: string }

const OPS: Op[] = ['=', '!=', '=~', '!~']
const HOURS = [1, 4, 24, 72, 168]

function toMatcher(r: Row): SilenceMatcher {
  return { name: r.name.trim(), value: r.value, isRegex: r.op === '=~' || r.op === '!~', isEqual: r.op === '=' || r.op === '=~' }
}

export default function SilenceModal({ initial, maxHours, exporterPod, onClose }: {
  initial: Record<string, string>
  maxHours: number
  // the alert's `pod` when it is the exporter's own
  exporterPod?: string
  onClose: () => void
}) {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, opts?: Record<string, unknown>) => t(key, { defaultValue: fallback, ...opts })
  const queryClient = useQueryClient()
  // a silence made from the Silences tab starts from one empty condition
  const [rows, setRows] = useState<Row[]>(() => {
    const from = Object.entries(initial).map(([name, value]) => ({ name, op: '=' as Op, value }))
    return from.length ? from : [{ name: '', op: '=', value: '' }]
  })
  const hours = HOURS.filter((h) => h <= maxHours)
  const [duration, setDuration] = useState(String(hours.includes(4) ? 4 : hours[0] ?? 1))
  const [comment, setComment] = useState('')
  const matchers = useMemo(() => rows.filter((r) => r.name.trim()).map(toMatcher), [rows])
  const [asked, setAsked] = useState(matchers)
  // ask for the preview once the conditions have stopped changing for a moment
  useEffect(() => {
    const id = setTimeout(() => setAsked(matchers), 400)
    return () => clearTimeout(id)
  }, [matchers])

  const preview = useQuery({
    queryKey: ['alert-inbox', 'silence-preview', asked],
    queryFn: () => api.previewAlertSilence(asked),
    enabled: asked.length > 0,
    retry: false,
  })
  const create = useMutation({
    mutationFn: () => api.createAlertSilence({ matchers, durationMinutes: Number(duration) * 60, comment: comment.trim() }),
    onSuccess: ({ silenceID }) => {
      queryClient.invalidateQueries({ queryKey: ['alert-inbox'] })
      announceCreated(window.location.pathname, [{ kind: 'Silence', name: silenceID }])
      onClose()
    },
  })
  const serverMessage = (e: unknown) => (e as { response?: { data?: { detail?: string } } })?.response?.data
  const previewError = preview.error ? serverMessage(preview.error) : null
  const set = (i: number, patch: Partial<Row>) => setRows((all) => all.map((r, j) => (j === i ? { ...r, ...patch } : r)))

  return (
    <Dialog
      title={tr('alertInbox.silence.title', 'Silence alerts')}
      subtitle={tr('alertInbox.silence.subtitle', 'In the alert store for this cluster: alerts matching every condition are not sent while the silence lasts.')}
      icon={<BellOff className="w-5 h-5 text-fg-neutral-muted" />}
      size="lg"
      body="scroll"
      onClose={onClose}
      busy={create.isPending}
      testId="silence-modal"
      footerStart={create.error ? <SaveFailure text={tr('alertInbox.silence.failedWith', 'The silence was not made: {{reason}}', { reason: failureText(create.error) })} /> : undefined}
      footer={
        <>
          <ActionButton size="small" className="hit-area-40" onClick={onClose} disabled={create.isPending}>{tr('common.cancel', 'Cancel')}</ActionButton>
          <ActionButton
            size="small"
            variant="brandSolid"
            loading={create.isPending}
            onClick={() => { clearCreated(); create.mutate() }}
            disabled={create.isPending || matchers.length === 0 || !comment.trim()}
            data-testid="silence-create"
          >
            {tr('alertInbox.silence.create', 'Silence')}
          </ActionButton>
        </>
      }
    >
      <div className="space-y-5">
        <section>
          <h3 className="mb-2 text-label-title text-fg-neutral-muted">{tr('alertInbox.silence.conditions', 'Label conditions')}</h3>
          <div className="space-y-2">
            {rows.map((r, i) => (
              <div key={i} className="flex flex-wrap items-center gap-2" data-testid="silence-matcher">
                <TextField mono value={r.name} onChange={(e) => set(i, { name: e.target.value })} placeholder="label"
                  className="w-44 max-w-full" aria-label={tr('alertInbox.silence.label', 'Label')} />
                <Select
                  className="w-20 font-mono"
                  placement="auto"
                  testId="silence-op"
                  ariaLabel={tr('alertInbox.silence.operator', 'Operator')}
                  value={r.op}
                  onChange={(op) => set(i, { op: op as Op })}
                  options={OPS.map((op) => ({ value: op, label: op }))}
                />
                <TextField mono value={r.value} onChange={(e) => set(i, { value: e.target.value })}
                  className="min-w-40 flex-1" aria-label={tr('alertInbox.silence.value', 'Value')} />
                <IconButton onClick={() => setRows((all) => all.filter((_, j) => j !== i))}
                  aria-label={tr('alertInbox.silence.remove', 'Remove condition')} icon={<X className="w-4 h-4" />} />
              </div>
            ))}
            <LinkButton size="xs" onClick={() => setRows((all) => [...all, { name: '', op: '=', value: '' }])} className="inline-flex items-center gap-1 min-h-6">
              <Plus className="w-3.5 h-3.5" /> {tr('alertInbox.silence.add', 'Add a condition')}
            </LinkButton>
            {exporterPod && matchers.some((m) => m.name === 'pod' && m.value === exporterPod) && (
              <p className="text-xs text-fg-warning-contrast" data-testid="silence-exporter-pod">{tr('alertInbox.silence.exporterPod', "`pod` is the exporter's own: when that Pod is replaced, this silence no longer matches.")}</p>
            )}
            <p className="text-xs text-fg-neutral-subtle">{tr('alertInbox.silence.clusterNote', 'The condition for this cluster is added when it is made.')}</p>
          </div>
        </section>

        <div className="grid gap-3 md:grid-cols-[180px_1fr]">
          <Field label={tr('alertInbox.silence.duration', 'Duration')}>
            {(ids) => (
              <Select
                id={ids.id}
                ariaLabel={tr('alertInbox.silence.duration', 'Duration')}
                value={duration}
                onChange={setDuration}
                options={hours.map((h) => ({ value: String(h), label: h < 24 ? tr('alertInbox.silence.hours', '{{n}} h', { n: h }) : tr('alertInbox.silence.days', '{{n}} d', { n: h / 24 }) }))}
              />
            )}
          </Field>
          <Field label={tr('alertInbox.silence.comment', 'Why (required)')}>
            {(ids) => (
              <TextField {...ids} aria-required value={comment} onChange={(e) => setComment(e.target.value)} maxLength={500}
                className="w-full" data-testid="silence-comment" />
            )}
          </Field>
        </div>

        <section data-testid="silence-preview">
          <h3 className="mb-2 text-label-title text-fg-neutral-muted">{tr('alertInbox.silence.affected', 'Alerts it would mute now')}</h3>
          {!previewAnswers(asked, matchers) ? (
            <p className="text-sm text-fg-neutral-subtle">-</p>
          ) : previewError ? (
            <p className="text-sm text-fg-warning-contrast">{previewError.detail || tr('alertInbox.silence.previewFailed', 'The conditions could not be checked.')}</p>
          ) : preview.data ? (
            <SilencePreviewAlerts preview={preview.data} />
          ) : (
            <p className="text-sm text-fg-neutral-subtle">-</p>
          )}
        </section>
      </div>
    </Dialog>
  )
}

// The count is every matching alert; the list pages through the alerts the store sent, and says so when the store
// cut them at its limit.
export function SilencePreviewAlerts({ preview }: { preview: SilencePreview }) {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, opts?: Record<string, unknown>) => t(key, { defaultValue: fallback, ...opts })
  const { items, nav } = usePagination(preview.alerts, 10)
  const cut = storeCut(preview)
  return (
    <>
      <p className="mb-2 text-sm text-fg-neutral" data-testid="silence-preview-count">
        {tr('alertInbox.silence.affectedCount', '{{count}} alerts', { count: preview.total })}
      </p>
      <ul className="space-y-1 text-xs">
        {items.map((a) => (
          <li key={a.fingerprint} className="flex flex-wrap gap-2 text-fg-neutral break-all"><span className="font-mono text-fg-neutral">{a.alertname}</span><span className="text-fg-neutral-subtle">{a.labels.namespace ?? ''}</span><span>{a.state}</span></li>
        ))}
      </ul>
      {nav}
      {cut && (
        <p className="mt-2 text-xs text-fg-warning-contrast">
          {tr('alertInbox.silence.storeCut', 'The alert store sent the first {{listed}} of {{total}} (its limit, alertStore.maxAlerts); the rest are counted but not listed.', cut)}
        </p>
      )}
    </>
  )
}
