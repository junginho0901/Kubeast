import { useCallback, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { RefreshCw } from '@/components/ui/icons'

import { Plot, StoredTable } from '@/components/ChatChart'
import { ActionButton } from '@/components/ui/ActionButton'
import type { ChatCaptured } from '@/modules/contract'
import type { ChatChartQuery } from '@/utils/chatChart'
import '../strings'
import { mayReadAgain, readAgain, type ReadAgainResult } from './rereadQuery'

// "Read again" under a saved answer's graph or read: one read now, when the button is pressed and never otherwise, as the
// person who presses it (the query routes check their grant). The stored value stays above, as it was captured; this one is
// drawn under it and kept nowhere. Shown only for a message of the person's own saved conversation (`captured`, which a
// streaming answer has not) and for a store a read can be made of (a trace store is left out, rereadQuery.ts).
type State = { phase: 'idle' } | { phase: 'reading' } | { phase: 'done'; at: number; result: ReadAgainResult | null } | { phase: 'failed'; message: string }

export default function ReadAgain({ query, captured }: { query: ChatChartQuery; sessionCluster: string | null; captured?: ChatCaptured }) {
  const { t } = useTranslation()
  const [state, setState] = useState<State>({ phase: 'idle' })
  const ctl = useRef<AbortController | null>(null)
  const press = useCallback(() => {
    ctl.current?.abort()
    const c = new AbortController()
    ctl.current = c
    setState({ phase: 'reading' })
    const now = Date.now()
    readAgain(query, now, c.signal).then(
      (result) => { if (!c.signal.aborted) setState({ phase: 'done', at: now, result }) },
      (err: unknown) => {
        if (c.signal.aborted) return
        const detail = (err as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail
        setState({ phase: 'failed', message: typeof detail === 'string' ? detail : err instanceof Error ? err.message : '' })
      },
    )
  }, [query])
  if (!captured || !mayReadAgain(query)) return null
  const busy = state.phase === 'reading'
  return (
    <>
      {state.phase === 'idle' || state.phase === 'reading' ? (
        <ActionButton size="xsmall" className="shrink-0" loading={busy} onClick={press} disabled={busy} data-testid="chat-read-again" prefixIcon={<RefreshCw aria-hidden className="h-3.5 w-3.5" />}>
          {t('dashboards.readAgain.button')}
        </ActionButton>
      ) : (
        <ActionButton size="xsmall" className="shrink-0" onClick={() => setState({ phase: 'idle' })} data-testid="chat-read-again-close">
          {t('dashboards.readAgain.close')}
        </ActionButton>
      )}
      {state.phase === 'failed' && <p className="basis-full text-t1 text-fg-critical-contrast" role="alert" data-testid="chat-read-again-failed">{t('dashboards.readAgain.failed', { reason: state.message })}</p>}
      {state.phase === 'done' && (
        <div className="basis-full" data-testid="chat-read-again-result">
          <p className="text-t1 text-fg-neutral-muted">{t('dashboards.readAgain.mark', { time: new Date(state.at).toLocaleString() })}</p>
          {state.result === null && <p className="text-t1 text-fg-neutral-muted">{t('dashboards.readAgain.nothing')}</p>}
          {state.result?.kind === 'series' && <div className="overflow-x-auto"><Plot chart={state.result.chart} width={460} height={160} /></div>}
          {state.result?.kind === 'values' && <StoredTable values={state.result.values} />}
        </div>
      )}
    </>
  )
}
