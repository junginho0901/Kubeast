import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Accordion } from '@/components/ui/Accordion'
import { ActionButton } from '@/components/ui/ActionButton'
import { Callout } from '@/components/ui/Callout'
import { Field } from '@/components/ui/Field'
import Select from '@/components/ui/Select'
import { TextField } from '@/components/ui/TextField'
import type { LogStoreKindName } from '@/services/api/clusters'
import {
  LABEL_SIGNALS,
  clearSignal,
  groupOf,
  problemOf,
  type LabelNamesForm,
  type LabelProblem,
  type LabelSignal,
  type PodInMetadata,
} from './labelNamesForm'

// The screen names stay English in every language.
const GROUP_TITLE: Record<LabelSignal, string> = { logs: 'Logs', traces: 'Traces', profiles: 'Profiles', metrics: 'Metrics' }

const FIELD_LABEL: Record<LabelSignal, Record<string, string>> = {
  logs: { cluster: 'Cluster label', namespace: 'Namespace label', pod: 'Pod label', container: 'Container label', service: 'Service label' },
  traces: { cluster: 'Cluster attribute', namespace: 'Namespace attribute' },
  profiles: { cluster: 'Cluster label', namespace: 'Namespace label', service: 'Service label' },
  metrics: { cluster: 'Cluster label' },
}

const PROBLEM_TEXT: Record<LabelProblem['reason'], { key: string; text: string }> = {
  chars: { key: 'cluster.edit.labelNames.problem.chars', text: 'Not a name this store takes: letters, digits and _ only, starting with a letter or _ (VictoriaLogs and trace attributes also take a dot).' },
  reserved: { key: 'cluster.edit.labelNames.problem.reserved', text: 'Names starting with __ are reserved.' },
  long: { key: 'cluster.edit.labelNames.problem.long', text: 'At most 100 characters.' },
  same: { key: 'cluster.edit.labelNames.problem.same', text: 'Another field here has the same name.' },
  pod: { key: 'cluster.edit.labelNames.problem.pod', text: 'The pod label of profiles is always "pod": use another name.' },
}

interface Props {
  form: LabelNamesForm
  setForm: (next: LabelNamesForm) => void
  // the signals whose feature is on, or that already hold names
  shown: Record<LabelSignal, boolean>
  problems: LabelProblem[]
  defaultKind: LogStoreKindName
  // opens the section when the cluster already has names
  startOpen: boolean
}

// Edit cluster's "Label names": a folded section, empty = the install's names. Every group has its own Clear.
export default function LabelNamesFields({ form, setForm, shown, problems, defaultKind, startOpen }: Props) {
  const { t } = useTranslation()
  const tr = (k: string, d: string, opts?: Record<string, unknown>) => t(k, { defaultValue: d, ...opts })
  const [open, setOpen] = useState(startOpen)
  const signals = LABEL_SIGNALS.filter((s) => shown[s])
  if (signals.length === 0) return null

  const setField = (signal: LabelSignal, field: string, value: string) => setForm({ ...form, [signal]: { ...form[signal], [field]: value } })

  return (
    <Accordion
      className="mt-5"
      data-testid="edit-labelnames"
      summaryProps={{ 'data-testid': 'edit-labelnames-toggle' }}
      title={tr('cluster.edit.labelNames.title', 'Label names')}
      open={open}
      onOpenChange={setOpen}
    >
      {open && (
        <>
          <p className="text-t1 text-fg-neutral-subtle">
            {tr('cluster.edit.labelNames.hint', "Leave empty to use the install's names. Set them only for a cluster whose collector names things differently.")}
          </p>
          {signals.map((signal) => (
            <Callout key={signal} className="mt-3" data-testid={`edit-labelnames-${signal}`}>
              <div className="flex items-center justify-between">
                <p className="text-xs font-semibold text-fg-neutral">{GROUP_TITLE[signal]}</p>
                <ActionButton
                  size="xsmall"
                  data-testid={`edit-labelnames-${signal}-clear`}
                  onClick={() => setForm(clearSignal(form, signal))}
                  disabled={groupOf(signal, form, defaultKind) === null}
                >
                  {tr('cluster.edit.labelNames.clear', 'Clear')}
                </ActionButton>
              </div>
              {signal === 'logs' && (
                <>
                  <Field className="mt-2" label={tr('cluster.edit.labelNames.logsKind', 'Store kind')}>
                    {(ids) => (
                      <Select
                        id={ids.id}
                        placement="auto"
                        testId="edit-labelnames-logs-kind"
                        ariaLabel={tr('cluster.edit.labelNames.logsKind', 'Store kind')}
                        value={form.logs.kind || defaultKind}
                        onChange={(v) => setForm({ ...form, logs: { ...form.logs, kind: v as LogStoreKindName } })}
                        options={[{ value: 'loki', label: 'Loki' }, { value: 'victorialogs', label: 'VictoriaLogs' }]}
                      />
                    )}
                  </Field>
                </>
              )}
              {Object.keys(FIELD_LABEL[signal]).map((field) => {
                const problem = problemOf(problems, signal, field)
                const value = (form[signal] as Record<string, string>)[field]
                return (
                  <div key={field}>
                    <Field className="mt-2" label={FIELD_LABEL[signal][field]}>
                      {(ids) => <>
                        <TextField
                          {...ids}
                          data-testid={`edit-labelnames-${signal}-${field}`}
                          value={value}
                          placeholder={tr('cluster.edit.labelNames.placeholder', 'install value')}
                          aria-invalid={problem ? true : undefined}
                          onChange={(e) => setField(signal, field, e.target.value)}
                          className="w-full"
                        />
                        {problem && (
                          <p data-testid={`edit-labelnames-${signal}-${field}-problem`} className="mt-1 text-t1 text-fg-critical">
                            {tr(PROBLEM_TEXT[problem.reason].key, PROBLEM_TEXT[problem.reason].text)}
                          </p>
                        )}
                      </>}
                    </Field>
                  </div>
                )
              })}
              {signal === 'logs' && (
                <>
                  <Field className="mt-2" label={tr('cluster.edit.labelNames.podInMetadata', 'Pod in structured metadata')}>
                    {(ids) => (
                      <Select
                        id={ids.id}
                        placement="auto"
                        testId="edit-labelnames-logs-podInMetadata"
                        ariaLabel={tr('cluster.edit.labelNames.podInMetadata', 'Pod in structured metadata')}
                        value={form.logs.podInMetadata}
                        onChange={(v) => setForm({ ...form, logs: { ...form.logs, podInMetadata: v as PodInMetadata } })}
                        options={[{ value: 'install', label: 'Install' }, { value: 'on', label: 'On' }, { value: 'off', label: 'Off' }]}
                      />
                    )}
                  </Field>
                </>
              )}
            </Callout>
          ))}
        </>
      )}
    </Accordion>
  )
}
