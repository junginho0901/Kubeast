import { ChevronRight } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import CustomDropdown from '@/components/CustomDropdown'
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

const inputClass = 'field mt-1 w-full'
const labelClass = 'field-label'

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
    <div className="mt-5 disclosure" data-testid="edit-labelnames">
      <button type="button" data-testid="edit-labelnames-toggle" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="flex w-full items-center gap-2 rounded-xl px-3 py-2.5 text-left text-sm font-bold text-ink focus-visible:outline-2 focus-visible:outline-primary-400">
        <ChevronRight aria-hidden="true" className={`h-4 w-4 shrink-0 transition-transform motion-reduce:transition-none ${open ? 'rotate-90' : ''}`} />
        {tr('cluster.edit.labelNames.title', 'Label names')}
      </button>
      {open && (
        <div className="px-3 pb-3">
          <p className="text-[11px] text-slate-500">
            {tr('cluster.edit.labelNames.hint', "Leave empty to use the install's names. Set them only for a cluster whose collector names things differently.")}
          </p>
          {signals.map((signal) => (
            <div key={signal} className="callout mt-3 p-3 block" data-testid={`edit-labelnames-${signal}`}>
              <div className="flex items-center justify-between">
                <p className="text-xs font-semibold text-ink">{GROUP_TITLE[signal]}</p>
                <button
                  type="button"
                  data-testid={`edit-labelnames-${signal}-clear`}
                  onClick={() => setForm(clearSignal(form, signal))}
                  disabled={groupOf(signal, form, defaultKind) === null}
                  className="btn-row inline-flex h-7 items-center px-2 text-xs disabled:opacity-50"
                >
                  {tr('cluster.edit.labelNames.clear', 'Clear')}
                </button>
              </div>
              {signal === 'logs' && (
                <>
                  <label className={`${labelClass} mt-2`}>{tr('cluster.edit.labelNames.logsKind', 'Store kind')}</label>
                  <CustomDropdown
                    className="mt-1"
                    placement="auto"
                    testId="edit-labelnames-logs-kind"
                    ariaLabel={tr('cluster.edit.labelNames.logsKind', 'Store kind')}
                    value={form.logs.kind || defaultKind}
                    onChange={(v) => setForm({ ...form, logs: { ...form.logs, kind: v as LogStoreKindName } })}
                    options={[{ value: 'loki', label: 'Loki' }, { value: 'victorialogs', label: 'VictoriaLogs' }]}
                  />
                </>
              )}
              {Object.keys(FIELD_LABEL[signal]).map((field) => {
                const problem = problemOf(problems, signal, field)
                const value = (form[signal] as Record<string, string>)[field]
                return (
                  <div key={field}>
                    <label className={`${labelClass} mt-2`}>{FIELD_LABEL[signal][field]}</label>
                    <input
                      data-testid={`edit-labelnames-${signal}-${field}`}
                      value={value}
                      placeholder={tr('cluster.edit.labelNames.placeholder', 'install value')}
                      aria-invalid={problem ? true : undefined}
                      onChange={(e) => setField(signal, field, e.target.value)}
                      className={inputClass}
                    />
                    {problem && (
                      <p data-testid={`edit-labelnames-${signal}-${field}-problem`} className="mt-1 text-[11px] text-notice-text-failed">
                        {tr(PROBLEM_TEXT[problem.reason].key, PROBLEM_TEXT[problem.reason].text)}
                      </p>
                    )}
                  </div>
                )
              })}
              {signal === 'logs' && (
                <>
                  <label className={`${labelClass} mt-2`}>{tr('cluster.edit.labelNames.podInMetadata', 'Pod in structured metadata')}</label>
                  <CustomDropdown
                    className="mt-1"
                    placement="auto"
                    testId="edit-labelnames-logs-podInMetadata"
                    ariaLabel={tr('cluster.edit.labelNames.podInMetadata', 'Pod in structured metadata')}
                    value={form.logs.podInMetadata}
                    onChange={(v) => setForm({ ...form, logs: { ...form.logs, podInMetadata: v as PodInMetadata } })}
                    options={[{ value: 'install', label: 'Install' }, { value: 'on', label: 'On' }, { value: 'off', label: 'Off' }]}
                  />
                </>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
