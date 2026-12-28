import { useDeferredValue, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ActionButton } from '@/components/ui/ActionButton'
import { Badge } from '@/components/ui/Badge'
import { Box } from '@/components/ui/Box'
import { TextField } from '@/components/ui/TextField'
import { isImeKey } from '@/utils/ime'
import { uiLang } from '@/utils/uiLang'
import { ALL } from '../variables'
import { TokenLine } from './AnswerParts'
import { Notices } from './Notices'
import { estimateInputTokens } from './tokens'
import { useViewActions, type ViewActionsInput } from './useViewActions'
import { viewBody } from './viewActions'
import { headClass } from '../toolbarSizes'

// "Ask the AI to filter" on the dashboard's view: one line of words, one request when pressed, the AI's sentence, and what the AI
// changed listed with its sign and one Undo. The filters and choices are the view's own (the address), never saved.
export default function ViewActionsBar({ input }: { input: ViewActionsInput }) {
  const { t } = useTranslation()
  const a = useViewActions(input)
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const ask = () => { if (text.trim() !== '' && !a.busy && !input.loading) void a.run(text.trim()) }
  // the tokens this press would send, counted before it is pressed (the request body is what the screen would send)
  // kept for the words and the view's lists, and asked about the words a moment behind the typing, so a key press does not count a large view again
  const words = useDeferredValue(text.trim())
  const { targets, filters } = input.screen
  const { dashboardId, cluster, timeZone, clusters } = input
  const { from, to } = input.time
  // the page makes these lists anew at each render: held by what they say
  const fixed = JSON.stringify(input.screen.base)
  const names = JSON.stringify(clusters ?? [])
  const estimate = useMemo(
    () => (open && words !== '' ? estimateInputTokens(viewBody({ text: words, screen: { targets, filters, base: JSON.parse(fixed) }, dashboardId, time: { from, to }, lang: uiLang(), timeZone, cluster, clusters: JSON.parse(names) })) : null),
    [open, words, targets, filters, fixed, dashboardId, from, to, timeZone, cluster, names],
  )
  // All is the bar's word, not the value it is written as
  const said = (values: string[]) => values.map((v) => (v === ALL ? t('dashboards.variables.all') : v)).join(', ')
  // a filter of several values is said in words, as the bar's chips say it
  const operator = (op: string) => (op === '=|' ? t('dashboards.variables.oneOf') : op === '!=|' ? t('dashboards.variables.noneOf') : op)
  return (
    <div className="flex min-w-0 flex-col gap-1" data-testid="view-actions">
      <div className="flex flex-wrap items-center gap-2">
        <ActionButton size="small" className={headClass} aria-expanded={open} onClick={() => setOpen((x) => !x)} data-testid="view-actions-open">{t('dashboards.ai.viewAsk')}</ActionButton>
        {open && (
          <>
            <TextField
              size="small" aria-label={t('dashboards.ai.viewAskLabel')} placeholder={t('dashboards.ai.viewAskPlaceholder')} value={text} maxLength={1000}
              onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !isImeKey(e)) ask() }}
              className="w-64" data-testid="view-actions-text"
            />
            <ActionButton size="small" loading={a.busy} disabled={a.busy || !!input.loading || text.trim() === ''} onClick={ask} data-testid="view-actions-apply">{t('dashboards.ai.viewApply')}</ActionButton>
            <TokenLine estimate={estimate} usage={a.usage} model={a.model} />
          </>
        )}
      </div>
      <div role="status" className="flex flex-col gap-1 text-xs empty:hidden" data-testid="view-actions-status">
        {a.busy && <p className="text-fg-neutral-muted">{t('dashboards.ai.working')}</p>}
        {a.say && <p className="whitespace-pre-wrap text-fg-neutral [overflow-wrap:anywhere]" data-testid="view-actions-say">{a.say}</p>}
        {a.failure && <p role="alert" className="text-fg-critical" data-testid="view-actions-failure">{t('dashboards.ai.failed', { reason: a.failure })}</p>}
        {a.unreadable && <p className="text-fg-warning-contrast">{t('dashboards.ai.unreadable')}</p>}
        {a.refused > 0 && <p className="text-fg-warning-contrast" data-testid="view-actions-refused">{t('dashboards.ai.dropped', { count: a.refused })}</p>}
        {a.kept > 0 && <p className="text-fg-warning-contrast" data-testid="view-actions-kept">{t('dashboards.ai.viewKept', { count: a.kept })}</p>}
        {a.full > 0 && <p className="text-fg-warning-contrast" data-testid="view-actions-full">{t('dashboards.ai.viewFull', { count: a.full })}</p>}
        {a.late && <p className="text-fg-warning-contrast" data-testid="view-actions-late">{t('dashboards.ai.viewLate')}</p>}
        {a.moved > 0 && <p className="text-fg-warning-contrast" data-testid="view-actions-moved">{t('dashboards.ai.viewMoved', { count: a.moved })}</p>}
      </div>
      <Notices items={a.notices} />
      {a.changes.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-xs" data-testid="view-actions-changed">
          <Badge tone="informative" title={t('dashboards.ai.viewMarkTitle')} data-testid="ai-changed-mark">{t('dashboards.ai.mark')}</Badge>
          <ul className="flex flex-wrap items-center gap-2">
            {a.changes.map((c, i) => (
              <li key={i} className="text-fg-neutral" data-testid="view-actions-change" data-ai-changed={c.kind === 'variable' ? `variable:${c.name}` : `filter:${c.key}`}>
                <Box padding="none" className="px-2 py-1">
                {c.kind === 'filter'
                  ? t('dashboards.ai.viewFilter', { key: c.key, op: c.operator, value: c.value, interpolation: { escapeValue: false } })
                  : c.kind === 'unfilter'
                    ? t('dashboards.ai.viewUnfilter', { key: c.key, op: operator(c.operator), value: c.value, interpolation: { escapeValue: false } })
                    : t('dashboards.ai.viewVariable', { name: c.name, before: said(c.before), after: said(c.after), interpolation: { escapeValue: false } })}
                </Box>
              </li>
            ))}
          </ul>
          <ActionButton size="xsmall" onClick={a.undo} data-testid="view-actions-undo">{t('dashboards.ai.undo')}</ActionButton>
        </div>
      )}
    </div>
  )
}
