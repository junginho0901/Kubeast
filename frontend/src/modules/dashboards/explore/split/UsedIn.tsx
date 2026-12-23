import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useTranslation } from 'react-i18next'

import '../../strings'
import { mayAsk, panelHref, readPanelsUsing, type UsedPanel } from './panelsUsing'

interface Props {
  store: string
  expr: string
  cluster: string
  // resource.dashboard.read on the cluster
  mayRead: boolean
}

type State = { kind: 'idle' } | { kind: 'reading' } | { kind: 'done'; items: UsedPanel[] } | { kind: 'failed' }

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
      (items) => !c.signal.aborted && setState({ kind: 'done', items }),
      () => !c.signal.aborted && setState({ kind: 'failed' }),
    )
  }
  return (
    <div className="flex flex-col gap-1" data-testid="explore-used-in">
      <button type="button" className="btn-row self-start" onClick={ask} disabled={state.kind === 'reading'} data-testid="explore-used-in-ask">
        {t('dashboards.explore.usedIn.ask')}
      </button>
      {state.kind === 'failed' && <p className="text-xs text-notice-text-failed" role="alert" data-testid="explore-used-in-failed">{t('dashboards.explore.usedIn.failed')}</p>}
      {state.kind === 'done' && state.items.length === 0 && <p className="text-xs text-slate-400" role="status" data-testid="explore-used-in-none">{t('dashboards.explore.usedIn.none')}</p>}
      {state.kind === 'done' && state.items.length > 0 && (
        <ul className="flex flex-col gap-0.5" aria-label={t('dashboards.explore.usedIn.list')} data-testid="explore-used-in-list">
          {state.items.map((p) => (
            <li key={`${p.dashboard_id}/${p.panel}`}>
              <Link to={panelHref(p)} className="text-sm text-primary-400 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-400" data-testid="explore-used-in-link">
                {p.dashboard_title} · {p.panel_title || p.panel}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
