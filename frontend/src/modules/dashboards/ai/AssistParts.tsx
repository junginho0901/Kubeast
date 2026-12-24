import { Fragment, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Undo2 } from 'lucide-react'

import type { BuilderSource } from '../edit/builder/source'
import { FieldSelect } from '../edit/controls'
import { inputClass } from '../edit/formText'
import { DRAWN_KINDS } from '../model'
import { MAX_QUERY_TRIES, readLines, type Ask, type Change, type ReadSummary } from './assist'
import { AnswerMarks, EvidenceLines, PanelQuestions, TokenLine } from './AnswerParts'
import { askPanelQuestion } from './panelQuestionAsk'
import { isFeedbackTask } from './feedback'
import { useAnswerId } from './useAnswerId'
import { AiMark } from './changedMarks'
import type { AiChangedByPanel } from './useAiChanged'
import { UNREADABLE_ANSWER, type AssistState } from './useAssist'

// The panel editor's AI parts. Buttons: the header's (fix with AI where the preview shows an error or nothing,
// explain, undo). Panel: the sentence, the model's question as choices, the explanation and the difference list. A
// press makes one request; nothing here asks on its own.

const RANGES = ['now-1h', 'now-6h', 'now-24h', 'now-7d']

export function AssistButtons({ a, broken }: { a: AssistState; broken: boolean }) {
  const { t } = useTranslation()
  if (!a.available) return null
  const mayFix = a.changes && a.tries < MAX_QUERY_TRIES
  return (
    <>
      {a.held.length > 0 && (
        <button type="button" className="btn btn-secondary inline-flex items-center gap-1.5" onClick={a.undo} data-testid="ai-undo">
          <Undo2 aria-hidden className="h-4 w-4" />{t('dashboards.ai.undo')}
        </button>
      )}
      {broken && a.changes && (
        <button type="button" className="btn btn-secondary inline-flex items-center gap-1.5" disabled={a.busy || !mayFix} onClick={() => void a.run('fix_query')} data-testid="ai-fix" title={mayFix ? undefined : t('dashboards.ai.tryLimit')}>
          {a.busy ? t('dashboards.ai.working') : t('dashboards.ai.fix')}
        </button>
      )}
      <button type="button" className="btn btn-secondary" disabled={a.busy} onClick={() => void a.run('explain_panel')} data-testid="ai-explain">
        {t('dashboards.ai.explain')}
      </button>
    </>
  )
}

function Choices({ ask, a, source }: { ask: Ask; a: AssistState; source: BuilderSource }) {
  const { t } = useTranslation()
  const [options, setOptions] = useState<string[]>([])
  useEffect(() => {
    let live = true
    // the screen's own lists, from the builder's kept reads; the model names the field and gets no list
    if (ask.field === 'namespace') void source.labelValues('namespace', '').then((r) => live && setOptions(r.items.slice(0, 200)))
    else if (ask.field === 'metric') void source.metrics('').then((r) => live && setOptions(r.items.map((m) => m.name).slice(0, 200)))
    else if (ask.field === 'range') setOptions(RANGES)
    else setOptions(DRAWN_KINDS.filter((k) => k !== 'text'))
    return () => { live = false }
  }, [ask.field, source])
  return (
    <label className="flex min-w-48 flex-col gap-1 text-xs font-semibold text-ink">
      {ask.question || t(`dashboards.ai.ask.${ask.field}`)}
      <FieldSelect value={a.answers[ask.field] ?? ''} onChange={(v) => a.choose(ask.field, v)} options={options.map((o) => ({ value: o, label: o }))} placeholder={t('dashboards.ai.choose')} ariaLabel={ask.question || t(`dashboards.ai.ask.${ask.field}`)} testId={`ai-ask-${ask.field}`} />
    </label>
  )
}

/** What the AI changed in a panel, field by field, before and after: in the editor's panel and in the Save dialog. */
export function ChangeTable({ changes, testId }: { changes: Change[]; testId: string }) {
  const { t } = useTranslation()
  return (
    <table className="w-full table-fixed text-xs" data-testid={testId}>
      <thead><tr className="text-left text-slate-400"><th className="w-28 py-1 font-medium">{t('dashboards.ai.field')}</th><th className="py-1 font-medium">{t('dashboards.ai.before')}</th><th className="py-1 font-medium">{t('dashboards.ai.after')}</th></tr></thead>
      <tbody>
        {changes.map((c) => (
          <tr key={c.key} className="align-top">
            <td className="py-1 pr-2 text-ink">{c.key.startsWith('query:') ? t('dashboards.ai.fieldQuery', { ref: c.key.slice(6) }) : c.key.startsWith('expr:') ? t('dashboards.ai.fieldExpr', { ref: c.key.slice(5) }) : t(`dashboards.ai.fieldName.${c.key}`)}</td>
            <td className="py-1 pr-2 font-mono text-slate-300 [overflow-wrap:anywhere]">{c.before || t('dashboards.ai.none')}</td>
            <td className="py-1 font-mono text-ink [overflow-wrap:anywhere]">{c.after}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

/** The Save dialog's list of what the AI help set in the panels, before and after: nothing when it set nothing. */
export function SaveAiChanges({ byPanel }: { byPanel: AiChangedByPanel }) {
  const { t } = useTranslation()
  const rows = Object.entries(byPanel)
  if (rows.length === 0) return null
  return (
    <section className="box flex flex-col gap-2 p-3" aria-label={t('dashboards.ai.saveTitle')} data-testid="editor-save-ai">
      <h3 className="flex items-center gap-1.5 text-xs font-semibold text-ink"><AiMark />{t('dashboards.ai.saveTitle')}</h3>
      <p className="text-xs text-slate-400">{t('dashboards.ai.saveNote')}</p>
      {rows.map(([slot, p]) => (
        <div key={slot} className="flex flex-col gap-1" data-testid="editor-save-ai-panel">
          <p className="text-xs font-semibold text-ink [overflow-wrap:anywhere]">{p.title || slot}</p>
          <ChangeTable changes={p.changes} testId={`editor-save-ai-diff-${slot}`} />
        </div>
      ))}
    </section>
  )
}

const READ_LINES_OPEN = 3

/** What the server read for an explanation, drawn above it: the first 3 lines of numbers open, the rest, the reads that failed and the queries it did not read folded. */
export function ReadReport({ summary }: { summary: ReadSummary | undefined }) {
  const { t } = useTranslation()
  const r = readLines(summary)
  if (!r) return null
  const facts = summary?.facts ?? []
  const shown = r.numbers.slice(0, READ_LINES_OPEN)
  const folded = r.numbers.slice(READ_LINES_OPEN)
  const more = folded.length > 0 || r.notes.length > 0 || r.limit.length > 0 || r.other.length > 0
  return (
    <section className="flex flex-col gap-1 text-xs text-slate-300" aria-label={t('dashboards.ai.readTitle', { count: summary?.reads ?? 0 })} data-testid="ai-read-report">
      <h4 className="font-semibold text-ink">{t('dashboards.ai.readTitle', { count: summary?.reads ?? 0 })}</h4>
      {facts.length > 0 && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5" data-testid="ai-read-facts">
          {facts.map((f) => (
            <Fragment key={f.name}>
              <dt className="text-slate-400">{t(`dashboards.ai.fact.${f.name}`, { defaultValue: f.name })}</dt>
              <dd className="font-mono text-ink">{f.name === 'state' ? t(`dashboards.slo.state.${f.value}`, { defaultValue: String(f.value) }) : f.value}{f.unit ? ` ${f.unit}` : ''}</dd>
            </Fragment>
          ))}
        </dl>
      )}
      {shown.length > 0 && <ul className="flex flex-col gap-0.5 font-mono [overflow-wrap:anywhere]" data-testid="ai-read-numbers">{shown.map((n) => <li key={n}>{n}</li>)}</ul>}
      {more && (
        <details className="disclosure" data-testid="ai-read-more">
          <summary className="px-2 py-1.5 text-xs">{t('dashboards.ai.readMore')}</summary>
          <ul className="flex flex-col gap-0.5 px-2 pb-2 font-mono [overflow-wrap:anywhere]">
            {folded.map((n) => <li key={n}>{n}</li>)}
            {r.notes.map((n) => <li key={n}>{n}</li>)}
          </ul>
          {r.limit.length > 0 && <p className="mt-1" data-testid="ai-not-read-limit">{t('dashboards.ai.notReadLimit', { refs: r.limit.join(', ') })}</p>}
          {r.other.length > 0 && <p className="mt-1" data-testid="ai-not-read-other">{t('dashboards.ai.notReadOther', { refs: r.other.join(', ') })}</p>}
        </details>
      )}
    </section>
  )
}

// `seeBefore`: the preview shows the panel as it was before the AI changed it (the draft is not changed); the editor holds it
export function AssistPanel({ a, source, seeBefore = false, onSeeBefore }: { a: AssistState; source: BuilderSource; seeBefore?: boolean; onSeeBefore?: (on: boolean) => void }) {
  const { t } = useTranslation()
  const [text, setText] = useState('')
  const [diff, setDiff] = useState(false)
  const answerId = useAnswerId(JSON.stringify([a.say, a.explanation, a.tries, a.usage?.prompt_tokens ?? 0, a.usage?.completion_tokens ?? 0]))
  if (!a.available) return null
  const mayAsk = a.changes && !a.busy
  const asked = a.asks.every((x) => !!a.answers[x.field])
  return (
    <section className="card flex flex-col gap-2 p-3" aria-label={t('dashboards.ai.title')} data-testid="ai-panel">
      {a.changes && (
        <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (mayAsk && text.trim()) void a.run('adjust', text) }}>
          <label className="flex min-w-64 flex-1 flex-col gap-1 text-xs font-semibold text-ink">
            {t('dashboards.ai.askLabel')}
            <input type="text" value={text} maxLength={1000} onChange={(e) => setText(e.target.value)} placeholder={t('dashboards.ai.askPlaceholder')} className={inputClass} data-testid="ai-text" />
          </label>
          <button type="button" className="btn btn-secondary h-8 px-3 py-0 text-xs" disabled={!mayAsk || !text.trim() || a.tries >= MAX_QUERY_TRIES} onClick={() => void a.run('write_query', text)} data-testid="ai-write-query">{t('dashboards.ai.writeQuery')}</button>
          <button type="submit" className="btn btn-secondary h-8 px-3 py-0 text-xs" disabled={!mayAsk || !text.trim()} data-testid="ai-adjust">{t('dashboards.ai.adjust')}</button>
        </form>
      )}
      {a.busy && <p className="text-xs text-slate-400" role="status">{t('dashboards.ai.working')}</p>}
      {a.failure && <p role="alert" className="text-xs text-notice-text-failed" data-testid="ai-failure">{a.failure === UNREADABLE_ANSWER ? t('dashboards.ai.unreadable') : t('dashboards.ai.failed', { reason: a.failure })}</p>}
      {a.say && <p className="text-sm text-ink [overflow-wrap:anywhere]" data-testid="ai-say">{a.say}</p>}
      {a.asks.length > 0 && (
        <div className="flex flex-wrap items-end gap-2" data-testid="ai-asks">
          {a.asks.map((x) => <Choices key={x.field} ask={x} a={a} source={source} />)}
          <button type="button" className="btn btn-primary" disabled={!asked || a.busy} onClick={() => void a.answer()} data-testid="ai-answer">{t('dashboards.ai.continue')}</button>
        </div>
      )}
      {a.explanation && <ReadReport summary={a.readSummary} />}
      {a.explanation && <p className="whitespace-pre-wrap text-sm text-ink [overflow-wrap:anywhere]" data-testid="ai-explanation">{a.explanation}</p>}
      {a.explanation && <EvidenceLines evidence={a.evidence} />}
      <TokenLine estimate={a.estimate ?? null} usage={a.usage} model={a.model} />
      {!a.busy && !a.failure && a.answered && isFeedbackTask(a.answered) && (a.say || a.explanation) && (
        <AnswerMarks key={answerId} surface="editor" task={a.answered} cluster={a.cluster} dashboardId={a.dashboardId} answerId={answerId} model={a.model} />
      )}
      <PanelQuestions onAsk={(q) => askPanelQuestion(a.run, q)} disabled={a.busy} />
      {a.dropped > 0 && <p className="text-xs text-slate-400">{t('dashboards.ai.dropped', { count: a.dropped })}</p>}
      {a.syntaxRefused && (
        <p className="text-xs text-notice-text-failed" role="status" data-testid="ai-syntax-refused">
          {t('dashboards.ai.syntaxRefused', { problem: t(`dashboards.explore.check.${a.syntaxRefused.key}`, a.syntaxRefused.params) })}
        </p>
      )}
      {a.held.length > 0 && (
        <div className="flex flex-col gap-2" data-testid="ai-held">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-300">
            <span>{t('dashboards.ai.changed', { count: a.held.length })}</span>
            <button type="button" className="btn-row" aria-expanded={diff} onClick={() => setDiff((d) => !d)} data-testid="ai-diff-toggle">{diff ? t('dashboards.ai.hideDiff') : t('dashboards.ai.showDiff')}</button>
            {onSeeBefore && a.original && (
              <button type="button" className="btn-row" aria-pressed={seeBefore} onClick={() => onSeeBefore(!seeBefore)} data-testid="ai-see-before">{seeBefore ? t('dashboards.ai.seeAfter') : t('dashboards.ai.seeBefore')}</button>
            )}
            <span className="text-slate-400">{t('dashboards.ai.notSaved')}</span>
          </div>
          {seeBefore && a.original && <p className="text-xs text-slate-300" role="status" data-testid="ai-before-note">{t('dashboards.ai.beforeNote')}</p>}
          {diff && <ChangeTable changes={a.held} testId="ai-diff" />}
          {a.held.some((c) => c.key === 'time') && <p className="text-xs text-slate-400">{t('dashboards.ai.timeNote')}</p>}
        </div>
      )}
    </section>
  )
}
