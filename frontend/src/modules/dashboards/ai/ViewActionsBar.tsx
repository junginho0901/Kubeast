import { useDeferredValue, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { isImeKey } from '@/utils/ime'
import { uiLang } from '@/utils/uiLang'
import { TokenLine } from './AnswerParts'
import { estimateInputTokens } from './tokens'
import { useViewActions, type ViewActionsInput } from './useViewActions'
import { viewBody } from './viewActions'

// "Ask the AI to filter" on the dashboard's view: one line of words, one request when pressed, the AI's sentence, and what the AI
// changed listed with its sign and one Undo. The filters and choices are the view's own (the address), never saved.
export default function ViewActionsBar({ input }: { input: ViewActionsInput }) {
  const { t } = useTranslation()
  const a = useViewActions(input)
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const ask = () => { if (text.trim() !== '' && !a.busy) void a.run(text.trim()) }
  // the tokens this press would send, counted before it is pressed (the request body is what the screen would send)
  // kept for the words and the view's lists, and asked about the words a moment behind the typing, so a key press does not count a large view again
  const words = useDeferredValue(text.trim())
  const { targets, filters } = input.screen
  const { dashboardId } = input
  const { from, to } = input.time
  const estimate = useMemo(
    () => (open && words !== '' ? estimateInputTokens(viewBody({ text: words, screen: { targets, filters, base: [] }, dashboardId, time: { from, to }, lang: uiLang() })) : null),
    [open, words, targets, filters, dashboardId, from, to],
  )
  return (
    <div className="flex min-w-0 flex-col gap-1" data-testid="view-actions">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn btn-secondary h-8 px-3 py-0 text-xs" aria-expanded={open} onClick={() => setOpen((x) => !x)} data-testid="view-actions-open">{t('dashboards.ai.viewAsk')}</button>
        {open && (
          <>
            <input
              aria-label={t('dashboards.ai.viewAskLabel')} placeholder={t('dashboards.ai.viewAskPlaceholder')} value={text} maxLength={1000}
              onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !isImeKey(e)) ask() }}
              className="h-8 w-64 rounded-lg border border-control bg-slate-700 px-2 text-xs text-ink" data-testid="view-actions-text"
            />
            <button type="button" className="btn btn-primary h-8 px-3 py-0 text-xs" disabled={a.busy || text.trim() === ''} onClick={ask} data-testid="view-actions-apply">{t('dashboards.ai.viewApply')}</button>
            <TokenLine estimate={estimate} usage={a.usage} model={a.model} />
          </>
        )}
      </div>
      <div role="status" className="flex flex-col gap-1 text-xs empty:hidden" data-testid="view-actions-status">
        {a.busy && <p className="text-slate-400">{t('dashboards.ai.working')}</p>}
        {a.say && <p className="whitespace-pre-wrap text-ink [overflow-wrap:anywhere]" data-testid="view-actions-say">{a.say}</p>}
        {a.failure && <p role="alert" className="text-notice-text-failed" data-testid="view-actions-failure">{t('dashboards.ai.failed', { reason: a.failure })}</p>}
        {a.unreadable && <p className="text-notice-text-warning">{t('dashboards.ai.unreadable')}</p>}
        {a.refused > 0 && <p className="text-notice-text-warning" data-testid="view-actions-refused">{t('dashboards.ai.dropped', { count: a.refused })}</p>}
        {a.kept > 0 && <p className="text-notice-text-warning" data-testid="view-actions-kept">{t('dashboards.ai.viewKept', { count: a.kept })}</p>}
      </div>
      {a.changes.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-xs" data-testid="view-actions-changed">
          <span className="rounded-md bg-primary-900 px-1.5 py-0.5 text-xs font-semibold text-primary-200" title={t('dashboards.ai.viewMarkTitle')} data-testid="ai-changed-mark">{t('dashboards.ai.mark')}</span>
          <ul className="flex flex-wrap items-center gap-2">
            {a.changes.map((c, i) => (
              <li key={i} className="rounded-lg border border-hairline px-2 py-1 text-ink" data-testid="view-actions-change" data-ai-changed={c.kind === 'filter' ? `filter:${c.key}` : `variable:${c.name}`}>
                {c.kind === 'filter'
                  ? t('dashboards.ai.viewFilter', { key: c.key, op: c.operator, value: c.value, interpolation: { escapeValue: false } })
                  : t('dashboards.ai.viewVariable', { name: c.name, before: c.before.join(', '), after: c.after.join(', '), interpolation: { escapeValue: false } })}
              </li>
            ))}
          </ul>
          <button type="button" className="btn-row" onClick={a.undo} data-testid="view-actions-undo">{t('dashboards.ai.undo')}</button>
        </div>
      )}
    </div>
  )
}
