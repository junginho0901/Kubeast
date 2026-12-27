import { Fragment, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Undo2 } from '@/components/ui/icons'

import { ActionButton } from '@/components/ui/ActionButton'
import { Accordion } from '@/components/ui/Accordion'
import { Callout } from '@/components/ui/Callout'
import { Field } from '@/components/ui/Field'
import { Table, TableBody, TableHead } from '@/components/ui/Table'
import { TextField } from '@/components/ui/TextField'
import { MAX_QUERY_TRIES, readLines, type Change, type ReadSummary } from './assist'
import { AskChoices } from './AskChoices'
import { Notices } from './Notices'
import { AnswerMarks, EvidenceLines, PanelQuestions, TokenLine } from './AnswerParts'
import { askPanelQuestion } from './panelQuestionAsk'
import { isFeedbackTask } from './feedback'
import { useAnswerId } from './useAnswerId'
import { AiMark } from './changedMarks'
import { NotPut } from './NotPut'
import type { AiChangedByPanel } from './useAiChanged'
import { ANSWER_FAILURES, type AssistState } from './useAssist'
import { AnswerCard, type CardRead } from './answer/AnswerCard'
import { isExpressionTarget } from '../expressions'

const NOTICE_KEYS = { namesUnread: 'dashboards.ai.namesUnread', namesBudget: 'dashboards.ai.namesBudget', namespaceNotListed: 'dashboards.ai.namespaceNotListed', namespaceShared: 'dashboards.ai.namespaceShared', namespaceUnread: 'dashboards.ai.namespaceUnread', namespaceUnchecked: 'dashboards.ai.namespaceUnchecked', languageUnsure: 'dashboards.ai.languageUnsure', otherLanguage: 'dashboards.ai.otherLanguage', clusterMoved: 'dashboards.ai.clusterMoved', storeMoved: 'dashboards.ai.storeMoved', nameTooLong: 'dashboards.ai.nameTooLong', traceNamespaceLeft: 'dashboards.ai.traceNamespaceLeft', thresholdsScaled: 'dashboards.ai.thresholdsScaled' } as const

// The panel editor's AI parts. Buttons: the header's (fix with AI where the preview shows an error or nothing,
// explain, undo). Panel: the sentence, the model's question as choices, the explanation and the difference list. A
// press makes one request; nothing here asks on its own.

export function AssistButtons({ a, broken }: { a: AssistState; broken: boolean }) {
  const { t } = useTranslation()
  if (!a.available) return null
  const mayFix = a.changes && a.tries < MAX_QUERY_TRIES
  return (
    <>
      {a.held.length > 0 && (
        <ActionButton onClick={a.undo} data-testid="ai-undo" prefixIcon={<Undo2 aria-hidden className="h-4 w-4" />}>
          {t('dashboards.ai.undo')}
        </ActionButton>
      )}
      {broken && a.changes && (
        <ActionButton loading={a.busy} disabled={a.busy || !mayFix} onClick={() => void a.run('fix_query')} data-testid="ai-fix" title={mayFix ? undefined : t('dashboards.ai.tryLimit')}>
          {t('dashboards.ai.fix')}
        </ActionButton>
      )}
      <ActionButton disabled={a.busy} onClick={() => void a.run('explain_panel')} data-testid="ai-explain">
        {t('dashboards.ai.explain')}
      </ActionButton>
    </>
  )
}

/** What the AI changed in a panel, field by field, before and after: in the editor's panel and in the Save dialog. */
export function ChangeTable({ changes, testId }: { changes: Change[]; testId: string }) {
  const { t } = useTranslation()
  return (
    <Table size="dense" fixed data-testid={testId}>
      <TableHead><tr className="text-left"><th className="w-28 py-1 font-medium">{t('dashboards.ai.field')}</th><th className="py-1 font-medium">{t('dashboards.ai.before')}</th><th className="py-1 font-medium">{t('dashboards.ai.after')}</th></tr></TableHead>
      <TableBody divided={false}>
        {changes.map((c) => (
          <tr key={c.key} className="align-top">
            <td className="py-1 pr-2 text-fg-neutral">{c.key.startsWith('query:') ? t('dashboards.ai.fieldQuery', { ref: c.key.slice(6) }) : c.key.startsWith('expr:') ? t('dashboards.ai.fieldExpr', { ref: c.key.slice(5) }) : t(`dashboards.ai.fieldName.${c.key}`)}</td>
            <td className="py-1 pr-2 font-mono text-fg-neutral-muted [overflow-wrap:anywhere]">{c.before || t('dashboards.ai.none')}</td>
            <td className="py-1 font-mono text-fg-neutral [overflow-wrap:anywhere]">{c.after}</td>
          </tr>
        ))}
      </TableBody>
    </Table>
  )
}

/** The Save dialog's list of what the AI help set in the panels, before and after: nothing when it set nothing. */
export function SaveAiChanges({ byPanel }: { byPanel: AiChangedByPanel }) {
  const { t } = useTranslation()
  const rows = Object.entries(byPanel)
  if (rows.length === 0) return null
  return (
    <Callout tone="magic" role="region" aria-label={t('dashboards.ai.saveTitle')} data-testid="editor-save-ai">
    <div className="flex flex-col gap-2">
      <h3 className="flex items-center gap-1.5 text-label-title text-fg-neutral"><AiMark />{t('dashboards.ai.saveTitle')}</h3>
      <p className="text-xs text-fg-neutral-muted">{t('dashboards.ai.saveNote')}</p>
      {rows.map(([slot, p]) => (
        <div key={slot} className="flex flex-col gap-1" data-testid="editor-save-ai-panel">
          <p className="text-xs font-semibold text-fg-neutral [overflow-wrap:anywhere]">{p.title || slot}</p>
          <ChangeTable changes={p.changes} testId={`editor-save-ai-diff-${slot}`} />
        </div>
      ))}
    </div>
    </Callout>
  )
}

const READ_LINES_OPEN = 3

/** What the server read for an explanation, drawn above it: the first 3 lines of numbers open, the rest, the reads that failed and the queries it did not read folded. */
// `open`: nothing was said of the read, so why it failed is not folded away
export function ReadReport({ summary, open = false }: { summary: ReadSummary | undefined; open?: boolean }) {
  const { t } = useTranslation()
  const r = readLines(summary)
  if (!r) return null
  const facts = summary?.facts ?? []
  const shown = r.numbers.slice(0, READ_LINES_OPEN)
  const folded = r.numbers.slice(READ_LINES_OPEN)
  const flat = open && r.notes.length === 0
  const more = folded.length > 0 || (!open && r.notes.length > 0) || (!flat && (r.limit.length > 0 || r.other.length > 0))
  return (
    <section className="flex flex-col gap-1 text-xs text-fg-neutral" aria-label={t('dashboards.ai.readTitle', { count: summary?.reads ?? 0 })} data-testid="ai-read-report">
      <h4 className="font-semibold text-fg-neutral">{t('dashboards.ai.readTitle', { count: summary?.reads ?? 0 })}</h4>
      {facts.length > 0 && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5" data-testid="ai-read-facts">
          {facts.map((f) => (
            <Fragment key={f.name}>
              <dt className="text-fg-neutral-muted">{t(`dashboards.ai.fact.${f.name}`, { defaultValue: f.name })}</dt>
              <dd className="font-mono text-fg-neutral">{f.name === 'state' ? t(`dashboards.slo.state.${f.value}`, { defaultValue: String(f.value) }) : f.value}{f.unit ? ` ${f.unit}` : ''}</dd>
            </Fragment>
          ))}
        </dl>
      )}
      {shown.length > 0 && <ul className="flex flex-col gap-0.5 font-mono [overflow-wrap:anywhere]" data-testid="ai-read-numbers">{shown.map((n) => <li key={n}>{n}</li>)}</ul>}
      {open && r.notes.length > 0 && <ul className="flex flex-col gap-0.5 font-mono [overflow-wrap:anywhere]" data-testid="ai-read-notes">{r.notes.map((n) => <li key={n}>{n}</li>)}</ul>}
      {/* with no note to show, the queries that were not read are the report: not folded away */}
      {open && r.notes.length === 0 && r.limit.length > 0 && <p data-testid="ai-not-read-limit">{t('dashboards.ai.notReadLimit', { refs: r.limit.join(', ') })}</p>}
      {open && r.notes.length === 0 && r.other.length > 0 && <p data-testid="ai-not-read-other">{t('dashboards.ai.notReadOther', { refs: r.other.join(', ') })}</p>}
      {more && (
        <Accordion title={t('dashboards.ai.readMore')} data-testid="ai-read-more">
          <ul className="flex flex-col gap-0.5 font-mono [overflow-wrap:anywhere]">
            {folded.map((n) => <li key={n}>{n}</li>)}
            {!open && r.notes.map((n) => <li key={n}>{n}</li>)}
          </ul>
          {!flat && r.limit.length > 0 && <p className="mt-1" data-testid="ai-not-read-limit">{t('dashboards.ai.notReadLimit', { refs: r.limit.join(', ') })}</p>}
          {!flat && r.other.length > 0 && <p className="mt-1" data-testid="ai-not-read-other">{t('dashboards.ai.notReadOther', { refs: r.other.join(', ') })}</p>}
        </Accordion>
      )}
    </section>
  )
}

// `seeBefore`: the preview shows the panel as it was before the AI changed it (the draft is not changed); the editor holds it
export function AssistPanel({ a, seeBefore = false, onSeeBefore, read = null, queries = [] }: { a: AssistState; seeBefore?: boolean; onSeeBefore?: (on: boolean) => void; read?: CardRead | null; queries?: { refId: string; expr?: string }[] }) {
  const { t } = useTranslation()
  const [text, setText] = useState('')
  const [diff, setDiff] = useState(false)
  const answerId = useAnswerId(JSON.stringify([a.say, a.explanation, a.tries, a.usage?.prompt_tokens ?? 0, a.usage?.completion_tokens ?? 0]))
  // the words that made a query move above the card, and the line is for what to change next
  const cardNumber = a.card?.n
  // only the words that were sent: what was typed since is for the next press
  const sent = useRef('')
  useEffect(() => { if (cardNumber) setText((now) => (now === sent.current ? '' : now)) }, [cardNumber])
  if (!a.available) return null
  const mayAsk = a.changes && !a.busy
  // one query with something in it: a new one is written without it, or it is refined; of several, the model is told them all
  const own = queries.filter((q) => !isExpressionTarget(q as Parameters<typeof isExpressionTarget>[0]))
  const refinable = own.length === 1 && !!own[0].expr?.trim()
  const followUp = refinable && !!a.card && !seeBefore
  const tried = a.tries >= MAX_QUERY_TRIES
  const send = (task: 'write_query' | 'adjust', extra?: { fresh?: boolean; refine?: boolean }) => {
    sent.current = text
    void a.run(task, text, {}, extra)
  }
  const refine = () => send('write_query', { refine: true })
  return (
    <Callout tone="magic" role="region" aria-label={t('dashboards.ai.title')} data-testid="ai-panel">
    <div className="flex flex-col gap-2">
      {a.changes && (
        <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (mayAsk && text.trim() && !(followUp && tried)) { if (followUp) refine(); else send('adjust') } }}>
          <Field className="min-w-64 flex-1" label={t('dashboards.ai.askLabel')}>
            {(ids) => <TextField {...ids} size="small" value={text} maxLength={1000} onChange={(e) => setText(e.target.value)} placeholder={followUp ? t('dashboards.explore.ai.followUp') : t('dashboards.ai.askPlaceholder')} data-testid="ai-text" />}
          </Field>
          <ActionButton size="small" disabled={!mayAsk || !text.trim() || tried} onClick={() => send('write_query', refinable ? { fresh: true } : undefined)} data-testid="ai-write-query">{t(refinable ? 'dashboards.explore.ai.writeNew' : 'dashboards.ai.writeQuery')}</ActionButton>
          {refinable && <ActionButton size="small" type={followUp ? 'submit' : 'button'} disabled={!mayAsk || !text.trim() || tried} onClick={followUp ? undefined : refine} data-testid="ai-refine">{t('dashboards.explore.ai.refine')}</ActionButton>}
          <ActionButton size="small" type={followUp ? 'button' : 'submit'} disabled={!mayAsk || !text.trim()} onClick={followUp ? () => send('adjust') : undefined} data-testid="ai-adjust">{t('dashboards.ai.adjust')}</ActionButton>
        </form>
      )}
      {a.busy && <p className="text-xs text-fg-neutral-muted" role="status">{t('dashboards.ai.working')}</p>}
      {a.failure && <p role="alert" className="text-xs text-fg-critical" data-testid="ai-failure">{a.failure in ANSWER_FAILURES ? t(ANSWER_FAILURES[a.failure]) : t('dashboards.ai.failed', { reason: a.failure })}</p>}
      {a.card && !seeBefore && !a.busy && (
        <>
          <p className="text-xs text-fg-neutral-muted wrap-anywhere" data-testid="ai-said">{a.card.said ? t('dashboards.explore.ai.youAsked', { words: a.card.said, interpolation: { escapeValue: false } }) : t('dashboards.aiCard.fixed')}</p>
          <AnswerCard
            key={a.card.ref}
            store={a.card.store}
            query={a.card.query}
            before={a.card.before}
            read={read}
            meta={a.card.meta}
            onFix={a.changes ? (q) => void a.putQuery(a.card!.ref, q) : undefined}
            labels={a.labelNames ? (parts) => a.labelNames!(parts?.what[0]) : undefined}
            onAiFix={a.changes && !tried ? () => void a.run('fix_query', '', {}, { ref: a.card!.ref }) : undefined}
          />
        </>
      )}
      {a.say && <p className="text-sm text-fg-neutral [overflow-wrap:anywhere]" data-testid="ai-say">{a.say}</p>}
      {a.notPut && <NotPut held={a.notPut} disabled={a.busy || !a.changes} onQuery={(ref, q) => void a.putQuery(ref, q)} onStore={a.searchIn} />}
      {a.loadNames && <AskChoices asks={a.asks} answers={a.answers} onChoose={a.choose} load={a.loadNames} busy={a.busy} onSubmit={() => void a.answer()} />}
      <Notices items={a.told ?? []} />
      {a.readSummary && <ReadReport summary={a.readSummary} open={!a.explanation} />}
      {a.explanation && <p className="whitespace-pre-wrap text-sm text-fg-neutral [overflow-wrap:anywhere]" data-testid="ai-explanation">{a.explanation}</p>}
      {a.explanation && <EvidenceLines evidence={a.evidence} />}
      <TokenLine estimate={a.estimate ?? null} usage={a.usage} model={a.model} />
      {!a.busy && !a.failure && a.answered && isFeedbackTask(a.answered) && (a.say || a.explanation) && (
        <AnswerMarks key={answerId} surface="editor" task={a.answered} cluster={a.cluster} dashboardId={a.dashboardId} answerId={answerId} model={a.model} />
      )}
      <PanelQuestions onAsk={(q) => askPanelQuestion(a.run, q)} disabled={a.busy} />
      {a.dropped > 0 && <p className="text-xs text-fg-neutral-muted">{t('dashboards.ai.dropped', { count: a.dropped })}</p>}
      {a.notices?.map((n) => <p key={n.key} role="status" className="text-xs text-fg-neutral-muted" data-testid="ai-notice">{t(NOTICE_KEYS[n.key], n.params)}</p>)}
      {a.syntaxRefused && (
        <p className="text-xs text-fg-critical" role="status" data-testid="ai-syntax-refused">
          {t('dashboards.ai.syntaxRefused', { problem: t(`dashboards.explore.check.${a.syntaxRefused.key}`, a.syntaxRefused.params) })}
        </p>
      )}
      {a.held.length > 0 && (
        <div className="flex flex-col gap-2" data-testid="ai-held">
          <div className="flex flex-wrap items-center gap-2 text-xs text-fg-neutral">
            <span>{t('dashboards.ai.changed', { count: a.held.length })}</span>
            <ActionButton size="xsmall" aria-expanded={diff} onClick={() => setDiff((d) => !d)} data-testid="ai-diff-toggle">{diff ? t('dashboards.ai.hideDiff') : t('dashboards.ai.showDiff')}</ActionButton>
            {onSeeBefore && a.original && (
              <ActionButton size="xsmall" pressed={seeBefore} onClick={() => onSeeBefore(!seeBefore)} data-testid="ai-see-before">{seeBefore ? t('dashboards.ai.seeAfter') : t('dashboards.ai.seeBefore')}</ActionButton>
            )}
            <span className="text-fg-neutral-muted">{t('dashboards.ai.notSaved')}</span>
          </div>
          {seeBefore && a.original && <p className="text-xs text-fg-neutral-muted" role="status" data-testid="ai-before-note">{t('dashboards.ai.beforeNote')}</p>}
          {diff && <ChangeTable changes={a.held} testId="ai-diff" />}
          {a.held.some((c) => c.key === 'time') && <p className="text-xs text-fg-neutral-muted">{t('dashboards.ai.timeNote')}</p>}
        </div>
      )}
    </div>
    </Callout>
  )
}
