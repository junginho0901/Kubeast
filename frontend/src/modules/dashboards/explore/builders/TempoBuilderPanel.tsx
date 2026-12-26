import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Plus, X } from '@/components/ui/icons'
import { IconButton } from '@/components/ui/IconButton'
import Select from '@/components/ui/Select'
import SuggestInput from '@/components/ui/SuggestInput'
import { TextField } from '@/components/ui/TextField'

import type { CompletionSource } from '../source'
import { HELP, LABEL, TEMPO_GRID } from '../controls'
import { EMPTY_TEMPO, SPAN_SCOPES, STATUS_CHOICES, TAG_OPS, buildTempoQuery, tempoProblem, type SpanScope, type StatusChoice, type TagOp, type TagScope, type TagTest, type TempoBuilderState } from './tempoBuilder'

interface Props {
  source: CompletionSource
  // the box's text now: the builder cannot read a query, so a text here is replaced by the first change
  value: string
  // the query the fields make, or '' while they cannot make one; called at each change a person makes
  onChange: (text: string) => void
  // Enter in a field does what Run does
  onRun: () => void
  // how many times Run was pressed: a problem is told after one
  attempted: number
}

const BLANK: TagTest = { scope: 'span', name: '', op: '=', value: '' }
const used = (x: TagTest) => x.name.trim() !== '' || x.value.trim() !== ''

// A list (services, span names, attribute names, one attribute's values) is read when its box is first focused, through
// the source's one-minute cache; typing reads nothing, and a source without trace names leaves the boxes to be typed in.
// The query is written to the card's preview as the fields change; an attribute line with no name and no value is left out.
export default function TempoBuilderPanel({ source, value, onChange, onRun, attempted }: Props) {
  const { t } = useTranslation()
  const [state, setState] = useState<TempoBuilderState>({ ...EMPTY_TEMPO, tags: [BLANK] })
  const [touched, setTouched] = useState(false)
  const [lists, setLists] = useState<Record<string, string[]>>({})
  const [failures, setFailures] = useState<Record<string, string>>({})
  const names = source.traceNames
  // the lists are kept by the store they were read from, so a late or earlier answer never shows under another one
  const of = `${source.scope?.cluster ?? ''}/${source.scope?.source ?? ''}/`
  const failed = failures[of]

  const load = (key: string, read: () => Promise<{ names: string[]; failed?: string }>) => {
    if (!names || lists[of + key]) return
    void read().then((a) => {
      setLists((l) => ({ ...l, [of + key]: a.names }))
      const why = a.failed
      if (why) setFailures((f) => ({ ...f, [of]: why }))
    })
  }
  const listOf = (key: string) => lists[of + key] ?? []
  const made = (s: TempoBuilderState): TempoBuilderState => ({ ...s, tags: s.tags.filter(used) })
  const change = (next: TempoBuilderState) => {
    setState(next)
    setTouched(true)
    onChange(buildTempoQuery(made(next)))
  }
  const setTag = (i: number, patch: Partial<TagTest>) => change({ ...state, tags: state.tags.map((x, k) => (k === i ? { ...x, ...patch } : x)) })
  const removeTag = (i: number) => change({ ...state, tags: state.tags.length === 1 ? [BLANK] : state.tags.filter((_, k) => k !== i) })
  const problem = tempoProblem(made(state))
  const tagFilled = state.tags.some((x) => x.name.trim() !== '' && x.value.trim() !== '')
  const told = problem && problem !== 'empty' && (attempted > 0 || (tagFilled && (problem === 'badTag' || problem === 'badRegex')))
  const replaces = !touched && value.trim() !== ''
  const cell = (width: string, label: string, child: ReactNode) => (
    <label className={`flex ${width} min-w-0 flex-col gap-1`}>
      <span className={LABEL}>{label}</span>
      {child}
    </label>
  )

  return (
    <form className="col-span-2 flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); onRun() }} data-testid="explore-tempo-builder">
      <div className={`${TEMPO_GRID} justify-start`} data-testid="explore-builder-grid">
        {cell('', t('dashboards.explore.tools.service'), <SuggestInput size="small" mono className="w-full min-w-0" suggestions={listOf('service')} value={state.service} aria-label={t('dashboards.explore.tools.service')} onFocus={() => load('service', () => names!.tagValues('resource.service.name'))} onChange={(v) => change({ ...state, service: v })} />)}
        {cell('', t('dashboards.explore.tools.spanName'), <SuggestInput size="small" mono className="w-full min-w-0" suggestions={listOf('name')} value={state.spanName} aria-label={t('dashboards.explore.tools.spanName')} onFocus={() => load('name', () => names!.tagValues('name'))} onChange={(v) => change({ ...state, spanName: v })} />)}
        {cell('', t('dashboards.explore.tools.minDuration'), <TextField size="small" mono value={state.minDuration} aria-label={t('dashboards.explore.tools.minDuration')} onChange={(e) => change({ ...state, minDuration: e.target.value })} />)}
        {cell('', t('dashboards.explore.tools.maxDuration'), <TextField size="small" mono value={state.maxDuration} aria-label={t('dashboards.explore.tools.maxDuration')} onChange={(e) => change({ ...state, maxDuration: e.target.value })} />)}
        {cell('', t('dashboards.explore.tools.status'), (
          <Select size="small" className="font-mono" value={state.status} ariaLabel={t('dashboards.explore.tools.status')} onChange={(v) => change({ ...state, status: v as StatusChoice })} options={STATUS_CHOICES.map((c) => ({ value: c, label: c || t('dashboards.explore.tools.statusAny') }))} />
        ))}
        {cell('', t('dashboards.explore.tools.spanScope'), (
          <Select
            size="small"
            className="font-mono"
            value={state.spanScope}
            ariaLabel={t('dashboards.explore.tools.spanScope')}
            onChange={(v) => change({ ...state, spanScope: v as SpanScope })}
            options={SPAN_SCOPES.map((c) => ({ value: c, label: t(`dashboards.explore.tools.scope${c === 'all' ? 'All' : c === 'root' ? 'Root' : 'Entry'}`) }))}
            testId="explore-builder-scope"
          />
        ))}
        <span aria-hidden />
        <span className={`${LABEL} col-span-7 mt-2`}>{t('dashboards.explore.tools.attributes')}</span>
        {state.tags.map((x, i) => {
          const nameKey = `names-${x.scope}`
          const valueKey = `values-${x.scope}.${x.name}`
          return (
            <div key={i} className="contents" data-testid="explore-builder-tag">
              <div className="w-36 min-w-0">
                <Select size="small" className="font-mono" value={x.scope} ariaLabel={t('dashboards.explore.tools.tagScope')} onChange={(v) => setTag(i, { scope: v === 'resource' ? 'resource' : 'span' })} options={(['span', 'resource'] as TagScope[]).map((sc) => ({ value: sc, label: sc }))} />
              </div>
              <div className="min-w-0"><SuggestInput size="small" mono className="w-full min-w-0" suggestions={listOf(nameKey)} value={x.name} placeholder={t('dashboards.explore.tools.tagName')} aria-label={t('dashboards.explore.tools.tagName')} onFocus={() => load(nameKey, () => names!.tagNames(x.scope))} onChange={(v) => setTag(i, { name: v })} /></div>
              <div className="min-w-0">
                <Select size="small" className="font-mono" value={x.op} ariaLabel={t('dashboards.explore.tools.operator')} onChange={(v) => setTag(i, { op: v as TagOp })} options={TAG_OPS.map((o) => ({ value: o, label: o }))} />
              </div>
              <div className="col-span-2 min-w-0"><SuggestInput size="small" mono className="w-full min-w-0" suggestions={listOf(valueKey)} value={x.value} placeholder={t('dashboards.explore.tools.value')} aria-label={t('dashboards.explore.tools.value')} onFocus={() => x.name && load(valueKey, () => names!.tagValues(`${x.scope}.${x.name}`))} onChange={(v) => setTag(i, { value: v })} /></div>
              <IconButton size="small" aria-label={t('dashboards.explore.tools.remove')} title={t('dashboards.explore.tools.remove')} onClick={() => removeTag(i)} data-testid="explore-builder-remove" icon={<X aria-hidden className="h-3.5 w-3.5" />} />
              {i === state.tags.length - 1 ? (
                <IconButton size="small" aria-label={t('dashboards.explore.tools.addTag')} title={t('dashboards.explore.tools.addTag')} data-testid="explore-builder-add" onClick={() => setState((s) => ({ ...s, tags: [...s.tags, BLANK] }))} icon={<Plus aria-hidden className="h-3.5 w-3.5" />} />
              ) : <span aria-hidden />}
            </div>
          )
        })}
      </div>
      {replaces && <p className={HELP} data-testid="explore-builder-note">{t('dashboards.explore.tools.builderReplaces')}</p>}
      {told && <p className="text-xs text-fg-critical" data-testid="explore-builder-problem">{t(`dashboards.explore.tools.problem.${problem}`)}</p>}
      {failed && <p className="text-xs text-fg-critical">{t('dashboards.explore.suggestionsFailed', { reason: failed })}</p>}
    </form>
  )
}
