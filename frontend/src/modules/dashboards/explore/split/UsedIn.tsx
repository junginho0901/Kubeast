import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ActionButton } from '@/components/ui/ActionButton'
import { LinkButton } from '@/components/ui/LinkButton'
import '../../strings'
import { mayAsk, panelHref, readPanelsUsing, type UsedPanel } from './panelsUsing'

interface Props {
  store: string
  expr: string
  cluster: string
  // resource.dashboard.read on the cluster
  mayRead: boolean
}

type State = { kind: 'idle' } | { kind: 'reading' } | { kind: 'done'; items: UsedPanel[]; unread: boolean; more: boolean; teamsUnread: boolean } | { kind: 'failed' }

// "Dashboards using this metric": a button under a Prometheus result that asks the service for the stored panels that
// read the same metric, once, when it is pressed. A new query forgets the answer; nothing is asked until the next press.
export default function UsedIn({ store, expr, cluster, mayRead }: Props) {
  const { t } = useTranslation()
  const [state, setState] = useState<State>({ kind: 'idle' })
  const gone = useRef<AbortController | null>(null)
  const key = `${cluster}\u0000${expr}`
  useEffect(() => {
    setState({ kind: 'idle' })
    return () => gone.current?.abort()
  }, [key])
  if (!mayRead || !mayAsk(store, expr, cluster)) return null
  const ask = () => {
    gone.current?.abort()
    const c = new AbortController()
    gone.current = c
    setState({ kind: 'reading' })
    readPanelsUsing(cluster, expr, c.signal).then(
      (found) => !c.signal.aborted && setState({ kind: 'done', ...found }),
      () => !c.signal.aborted && setState({ kind: 'failed' }),
    )
  }
  return (
    <div className="flex flex-col gap-1" data-testid="explore-used-in">
      <ActionButton size="xsmall" className="self-start" onClick={ask} disabled={state.kind === 'reading'} loading={state.kind === 'reading'} data-testid="explore-used-in-ask">
        {t('dashboards.explore.usedIn.ask')}
      </ActionButton>
      {state.kind === 'failed' && <p className="text-xs text-fg-critical" role="alert" data-testid="explore-used-in-failed">{t('dashboards.explore.usedIn.failed')}</p>}
      {state.kind === 'done' && state.items.length === 0 && !state.teamsUnread && <p className="text-xs text-fg-neutral-muted" role="status" data-testid="explore-used-in-none">{t(state.unread ? 'dashboards.explore.usedIn.unread' : 'dashboards.explore.usedIn.none')}</p>}
      {state.kind === 'done' && state.teamsUnread && <p className="text-xs text-fg-critical" role="alert" data-testid="explore-used-in-teams-unread">{t('dashboards.list.teamsUnread')}</p>}
      {state.kind === 'done' && state.items.length > 0 && (
        <ul className="flex flex-col gap-0.5" aria-label={t('dashboards.explore.usedIn.list')} data-testid="explore-used-in-list">
          {state.items.map((p) => (
            <li key={`${p.dashboard_id}/${p.panel}`}>
              <LinkButton to={panelHref(p)} size="sm" data-testid="explore-used-in-link">
                {p.dashboard_title} · {p.panel_title || p.panel}
              </LinkButton>
            </li>
          ))}
        </ul>
      )}
      {state.kind === 'done' && state.items.length > 0 && <p className="text-xs text-fg-neutral-muted" data-testid="explore-used-in-library">{t('dashboards.explore.usedIn.library')}</p>}
      {state.kind === 'done' && state.items.length > 0 && state.more && <p className="text-xs text-fg-neutral-muted" role="status" data-testid="explore-used-in-more">{t('dashboards.explore.usedIn.more')}</p>}
    </div>
  )
}
