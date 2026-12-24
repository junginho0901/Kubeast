import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Plus, X } from '@/components/ui/icons'
import { ActionButton } from '@/components/ui/ActionButton'
import { IconButton } from '@/components/ui/IconButton'
import Select from '@/components/ui/Select'
import SuggestInput from '@/components/ui/SuggestInput'
import { TextField } from '@/components/ui/TextField'

import type { CompletionSource } from '../source'
import { queryApi } from '../../api'
import { estimateBytes, estimateNotServed } from './logEstimate'
import { HELP, LABEL, LOG_GRID } from '../controls'
import {
  COUNT_WINDOWS, MATCH_OPS, buildLogQuery, matcherProblem, parseLogQuery,
  type LogBuilderState, type LogBuilderStore, type Matcher, type MatchOp,
} from './logBuilder'

interface Props {
  store: LogBuilderStore
  source: CompletionSource
  // the box's text now: a query of the builder's own shape is taken up for editing
  value: string
  // the query the fields make, or '' while they cannot make one; called at each change a person makes
  onChange: (text: string) => void
  // Enter in a field does what Run does
  onRun: () => void
  // how many times Run was pressed: a problem is told after one, or once a line is filled
  attempted: number
  // where a size estimate is read from: the cluster and namespace, and the range now (null: it cannot be read)
  estimate?: { cluster: string; namespace: string; storeName: string; range: () => { fromMs: number; toMs: number } | null }
}

const BLANK: Matcher = { label: '', op: '=', value: '' }
const used = (m: Matcher) => m.label.trim() !== '' || m.value.trim() !== ''

// Label names are read once when the panel opens, a label's values once when its value box is focused; both through the
// completion source, which keeps an answer a minute, and none while a person types. The query is written to the card's
// preview as the fields change; a line with no label and no value is left out of it.
export default function LogBuilderPanel({ store, source, value, onChange, onRun, attempted, estimate }: Props) {
  const { t } = useTranslation()
  // one read per press: 'off' once the store said it does not serve it, which hides the button
  const [size, setSize] = useState<{ status: 'idle' } | { status: 'loading' } | { status: 'done'; text: string } | { status: 'failed' } | { status: 'off' }>({ status: 'idle' })
  const estimateSize = () => {
    const r = estimate?.range()
    if (!estimate || !r || value.trim() === '') return
    setSize({ status: 'loading' })
    void queryApi.logEstimate(estimate.cluster, value, new Date(r.fromMs).toISOString(), new Date(r.toMs).toISOString(), undefined, estimate.namespace || undefined, estimate.storeName || undefined).then(
      (a) => setSize({ status: 'done', text: t('dashboards.explore.tools.estimateIs', { size: estimateBytes(a.bytes), streams: a.streams, entries: a.entries }) }),
      (err: unknown) => setSize(estimateNotServed(err) ? { status: 'off' } : { status: 'failed' }),
    )
  }
  const [parsed] = useState(() => parseLogQuery(store, value))
  const [state, setState] = useState<LogBuilderState>(() => parsed ?? { matchers: [BLANK], contains: '', mode: 'lines', window: '5m' })
  const [touched, setTouched] = useState(false)
  const [labels, setLabels] = useState<string[]>([])
  const [values, setValues] = useState<Record<string, { value: string; count?: string }[]>>({})
  const [failed, setFailed] = useState('')

  useEffect(() => {
    let gone = false
    void source.suggest({ kind: 'labelName', prefix: '', from: 0, to: 0 }).then((a) => {
      if (gone) return
      setLabels(a.items.filter((s) => s.kind === 'label').map((s) => s.label))
      setFailed(a.failed ?? '')
    })
    return () => { gone = true }
  }, [source])

  const loadValues = (label: string) => {
    if (!label || values[label]) return
    void source.suggest({ kind: 'labelValue', prefix: '', from: 0, to: 0, label, op: '=', quote: '"' }).then((a) => {
      setValues((v) => ({ ...v, [label]: a.items.map((s) => ({ value: s.label, count: s.detail })) }))
      if (a.failed) setFailed(a.failed)
    })
  }

  const change = (next: LogBuilderState) => {
    setState(next)
    setTouched(true)
    onChange(buildLogQuery(store, { ...next, matchers: next.matchers.filter(used) }))
  }
  const setMatcher = (i: number, patch: Partial<Matcher>) => change({ ...state, matchers: state.matchers.map((m, k) => (k === i ? { ...m, ...patch } : m)) })
  const removeMatcher = (i: number) => change({ ...state, matchers: state.matchers.length === 1 ? [BLANK] : state.matchers.filter((_, k) => k !== i) })
  const rows = state.matchers.filter(used)
  const problem = matcherProblem(store, rows)
  const filled = rows.some((m) => m.label.trim() !== '' && m.value.trim() !== '')
  const replaces = !parsed && !touched && value.trim() !== ''

  return (
    <form className="col-span-2 flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); onRun() }} data-testid="explore-log-builder">
      <div className={`${LOG_GRID} justify-start`} role="group" aria-label={t('dashboards.explore.tools.labelFilters')} data-testid="explore-builder-grid">
        <span className={`${LABEL} col-span-5`}>{t('dashboards.explore.tools.labelFilters')}</span>
        {state.matchers.map((m, i) => (
          <div key={i} className="contents" data-testid="explore-builder-matcher">
            <div className="min-w-0"><SuggestInput size="small" mono className="w-full min-w-0" suggestions={labels} value={m.label} placeholder={t('dashboards.explore.tools.label')} aria-label={t('dashboards.explore.tools.label')} onChange={(v) => setMatcher(i, { label: v })} /></div>
            <div className="min-w-0">
              <Select size="small" className="font-mono" value={m.op} ariaLabel={t('dashboards.explore.tools.operator')} onChange={(v) => setMatcher(i, { op: v as MatchOp })} options={MATCH_OPS.map((o) => ({ value: o, label: o }))} />
            </div>
            <div className="min-w-0"><SuggestInput size="small" mono className="w-full min-w-0" suggestions={(values[m.label] ?? []).map((v) => ({ value: v.value, note: v.count }))} value={m.value} placeholder={t('dashboards.explore.tools.value')} aria-label={t('dashboards.explore.tools.value')} onFocus={() => loadValues(m.label)} onChange={(v) => setMatcher(i, { value: v })} /></div>
            <IconButton size="small" aria-label={t('dashboards.explore.tools.remove')} title={t('dashboards.explore.tools.remove')} onClick={() => removeMatcher(i)} data-testid="explore-builder-remove" icon={<X aria-hidden className="h-3.5 w-3.5" />} />
            {i === state.matchers.length - 1 ? (
              <IconButton size="small" aria-label={t('dashboards.explore.tools.addLabel')} title={t('dashboards.explore.tools.addLabel')} data-testid="explore-builder-add" onClick={() => setState((s) => ({ ...s, matchers: [...s.matchers, BLANK] }))} icon={<Plus aria-hidden className="h-3.5 w-3.5" />} />
            ) : <span aria-hidden />}
          </div>
        ))}
        <label className="col-span-2 mt-2 flex min-w-0 flex-col gap-1">
          <span className={LABEL}>{t('dashboards.explore.tools.contains')}</span>
          <TextField size="small" mono value={state.contains} aria-label={t('dashboards.explore.tools.contains')} onChange={(e) => change({ ...state, contains: e.target.value })} />
        </label>
        <div className="mt-2 flex min-w-0 items-end gap-2">
          <label className="flex min-w-0 flex-1 flex-col gap-1">
            <span className={LABEL}>{t('dashboards.explore.tools.mode')}</span>
            <Select
              size="small"
              className="font-mono"
              value={state.mode}
              ariaLabel={t('dashboards.explore.tools.mode')}
              onChange={(v) => change({ ...state, mode: v === 'count' ? 'count' : 'lines' })}
              options={[{ value: 'lines', label: t('dashboards.explore.tools.modeLines') }, { value: 'count', label: t('dashboards.explore.tools.modeCount') }]}
            />
          </label>
          {state.mode === 'count' && store === 'loki' && (
            <label className="flex w-28 min-w-0 shrink flex-col gap-1">
              <span className={LABEL}>{t('dashboards.explore.tools.window')}</span>
              <Select size="small" className="font-mono" value={state.window} ariaLabel={t('dashboards.explore.tools.window')} onChange={(v) => change({ ...state, window: v })} options={COUNT_WINDOWS.map((w) => ({ value: w, label: w }))} />
            </label>
          )}
        </div>
      </div>
      {store === 'loki' && estimate && size.status !== 'off' && (
        <div className="flex items-center gap-2" data-testid="explore-builder-estimate">
          <ActionButton size="xsmall" onClick={estimateSize}>{t('dashboards.explore.tools.estimate')}</ActionButton>
          {size.status === 'loading' && <span className={HELP}>{t('dashboards.explore.tools.estimating')}</span>}
          {size.status === 'done' && <span className={HELP} role="status">{size.text}</span>}
          {size.status === 'failed' && <span className="text-xs text-fg-critical" role="status">{t('dashboards.explore.tools.estimateFailed')}</span>}
        </div>
      )}
      {replaces && <p className={HELP} data-testid="explore-builder-note">{t('dashboards.explore.tools.builderReplaces')}</p>}
      {problem && (filled || attempted > 0) && <p className="text-xs text-fg-critical" data-testid="explore-builder-problem">{t(`dashboards.explore.tools.problem.${problem}`)}</p>}
      {failed && <p className="text-xs text-fg-critical">{t('dashboards.explore.suggestionsFailed', { reason: failed })}</p>}
    </form>
  )
}
