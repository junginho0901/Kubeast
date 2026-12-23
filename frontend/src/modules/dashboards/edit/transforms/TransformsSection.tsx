import { useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { placesVersion, subscribePlaces } from '../../transforms/places'
import { useTranslation } from 'react-i18next'

import { isImeKey } from '@/utils/ime'
import type { AssistState } from '../../ai/useAssist'
import type { Query } from '../../model'
import type { PanelResult } from '../../panels/common'
import { RUN_TRANSFORMS } from '../../transforms'
import { FieldSelect } from '../controls'
import type { TransformRow } from '../draft'
import { inputClass } from '../formText'
import TransformStepCard from './TransformStepCard'
import { addStep, FORM_IDS, inputOf, moveStep, nameOfTransform, removeStep, summaryOf } from './transformEdit'
import { runOf } from './transformInfo'
import { labelOfTransform, searchTransforms } from './transformChoices'

interface Props {
  rows: TransformRow[]
  onChange: (rows: TransformRow[]) => void
  queries: Query[]
  kind: string
  // the answer the preview read, before the transformations
  result: PanelResult | null
  aiChanged: ReadonlySet<string>
  assist: Pick<AssistState, 'available' | 'changes' | 'busy' | 'run'>
  problem: (field: string) => string
}

/** The Transformations section of the panel editor, after the queries: the steps as cards, a step added from a list, and the AI's "make one" line. Works on the answer already read; it asks for nothing. */
export default function TransformsSection({ rows, onChange, queries, kind, result, aiChanged, assist, problem }: Props) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(rows.length > 0)
  const [text, setText] = useState('')
  const [find, setFind] = useState('')
  // a card keeps its own state (form or JSON, before/after open) wherever it moves: its key is its own, not its place. The
  // list changes from outside too (the AI, an undo); then the keys are the places until the next move here
  const next = useRef(0)
  const [keys, setKeys] = useState<string[]>(() => rows.map(() => `k${next.current++}`))
  const live = keys.length === rows.length ? keys : rows.map((_, i) => `r${i}`)
  const move = (at: number, by: -1 | 1) => {
    const to = at + by
    if (to < 0 || to >= rows.length) return
    const k = [...live]
    ;[k[at], k[to]] = [k[to], k[at]]
    setKeys(k)
    onChange(moveStep(rows, at, by))
  }
  const remove = (at: number) => {
    setKeys(live.filter((_, j) => j !== at))
    onChange(removeStep(rows, at))
  }
  const add = (id: string) => {
    setKeys([...live, `k${next.current++}`])
    onChange(addStep(rows, id, refIds))
  }
  // the steps are run for the before/after and the row counts only while the section is open
  const places = useSyncExternalStore(subscribePlaces, placesVersion, placesVersion)
  // `places` changes when a table a step waits for has arrived
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const run = useMemo(() => (open ? runOf(result, rows, kind, queries) : null), [open, result, rows, kind, queries, places])
  const refIds = queries.map((q) => q.refId).filter(Boolean)
  const others = RUN_TRANSFORMS.filter((id) => !(FORM_IDS as readonly string[]).includes(id)).sort()
  const all = [
    ...FORM_IDS.map((id) => ({ value: id, label: nameOfTransform(id) })),
    ...others.map((id) => ({ value: id, label: labelOfTransform(id) })),
  ]
  const choices = searchTransforms(all, find)
  const ask = () => {
    if (assist.busy || !text.trim()) return
    void assist.run('write_transform', text.trim())
  }
  return (
    <details className="rounded-xl border border-hairline bg-slate-800" open={open} onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)} data-testid="panel-transforms" data-ai-changed={aiChanged.has('transforms') ? 'true' : undefined}>
      <summary className="min-h-8 cursor-pointer select-none rounded-xl px-3 py-1.5 text-sm font-medium text-ink focus-visible:outline-2 focus-visible:outline-primary-400">
        {t('dashboards.edit.xform.title', { count: rows.length })}
        {rows.length > 0 && <span className="ml-2 text-xs font-normal text-slate-400" data-testid="xform-summary">{summaryOf(rows)}</span>}
      </summary>
      <div className="flex flex-col gap-3 border-t border-hairline p-3">
        {rows.length === 0 && <p className="text-xs text-slate-400" data-testid="xform-none">{t('dashboards.edit.xform.none')}</p>}
        {rows.map((row, i) => (
          <TransformStepCard
            key={live[i]}
            row={row}
            at={i}
            count={rows.length}
            run={run}
            input={inputOf(run, i)}
            refIds={refIds}
            problem={problem(`transforms.${i}.options`)}
            onChange={(next) => onChange(rows.map((r, j) => (j === i ? next : r)))}
            onMove={(by) => move(i, by)}
            onRemove={() => remove(i)}
            onExplain={assist.available ? () => void assist.run('explain_transform', '', {}, { step: i }) : undefined}
            busy={assist.busy}
          />
        ))}
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="search"
            value={find}
            onChange={(e) => setFind(e.target.value)}
            placeholder={t('dashboards.edit.xform.search')}
            aria-label={t('dashboards.edit.xform.search')}
            className={`${inputClass} h-8 w-44`}
            data-testid="xform-search"
          />
          {choices.length === 0 && <span className="text-xs text-slate-400" data-testid="xform-search-none">{t('dashboards.edit.xform.searchNone')}</span>}
          <FieldSelect value="" onChange={(id) => id && add(id)} disabled={choices.length === 0} ariaLabel={t('dashboards.edit.xform.add')} placeholder={t('dashboards.edit.xform.add')} testId="xform-add" options={choices} />
          {assist.changes && (
            <>
              <input
                type="text"
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && !isImeKey(e)) { e.preventDefault(); ask() } }}
                placeholder={assist.busy ? t('dashboards.edit.xform.working') : t('dashboards.edit.xform.askPlaceholder')}
                aria-label={t('dashboards.edit.xform.ask')}
                className={`${inputClass} max-w-md flex-1`}
                data-testid="xform-ai-input"
              />
              <button type="button" className="btn-row" onClick={ask} data-testid="xform-ai-make">{assist.busy ? t('dashboards.edit.xform.working') : t('dashboards.edit.xform.make')}</button>
            </>
          )}
        </div>
      </div>
    </details>
  )
}
