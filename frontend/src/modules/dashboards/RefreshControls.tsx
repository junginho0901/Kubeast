import { useTranslation } from 'react-i18next'
import { Pause, Play, RefreshCw, X } from 'lucide-react'

import CustomDropdown from '@/components/CustomDropdown'
import { useAfter } from './screenHooks'
import { refreshState, type RefreshState } from './refreshState'
import { autoRefreshSeconds, refreshChoices, secondsText } from './timeRange'

interface Props {
  // the refresh as the address writes it ('' is off)
  refresh: string
  // the length of the range, which Auto takes its interval from
  spanMs?: number
  paused: boolean
  onRefresh: (refresh: string) => void
  onPause: (paused: boolean) => void
  onNow: () => void
  // the panels' reads are on their way, and cancelling all of them
  busy?: boolean
  onCancel?: () => void
  // how many refreshes in a row have failed, and when the last one succeeded; the dot beside the interval shows them
  failures?: number
  updatedAtMs?: number
}

const DOT: Record<Exclude<RefreshState, 'off' | 'paused'>, string> = { ok: 'bg-emerald-600', fetching: 'bg-primary-400', delayed: 'bg-amber-500', error: 'bg-red-600' }

// Refresh now, the interval and the pause: a paused view stops its ticks and keeps its interval, a press on Refresh
// still reads at once. The pause is the viewer's, not the document's (nothing is saved). While reads have been on their
// way for more than a second the button cancels them all instead.
export default function RefreshControls({ refresh, spanMs = 0, paused, onRefresh, onPause, onNow, busy = false, onCancel, failures, updatedAtMs }: Props) {
  const { t } = useTranslation()
  // a page that does not pass the read outcome (failures, updatedAtMs) gets no dot: green would claim reads that were not watched
  const watched = failures !== undefined || updatedAtMs !== undefined
  const state = refreshState({ refresh, paused, busy, failures: failures ?? 0 })
  const cancelling = useAfter(busy, 1000) && !!onCancel
  const options = refreshChoices(refresh).map((r) => ({ value: r, label: r === 'auto' ? t('dashboards.view.refreshAuto', { interval: spanMs > 0 ? secondsText(autoRefreshSeconds(spanMs)) : '-' }) : r ? t('dashboards.view.every', { interval: r }) : t('dashboards.view.refreshOff') }))
  return (
    <div className="flex items-center gap-2">
      <button
        type="button"
        onClick={cancelling ? onCancel : onNow}
        aria-label={cancelling ? t('dashboards.view.cancelReads') : t('dashboards.view.refresh')}
        title={cancelling ? t('dashboards.view.cancelReads') : t('dashboards.view.refresh')}
        className="flex h-8 w-8 items-center justify-center rounded-lg border border-control bg-slate-800 text-ink hover:bg-slate-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-400"
        data-testid={cancelling ? 'dashboard-cancel' : 'dashboard-refresh'}
      >
        {cancelling ? <X aria-hidden className="h-4 w-4" /> : <RefreshCw aria-hidden className="h-4 w-4" />}
      </button>
      <div className="w-44">
        <CustomDropdown size="sm" options={options} value={refresh} onChange={onRefresh} ariaLabel={t('dashboards.view.autoRefresh')} testId="dashboard-refresh-choice" />
      </div>
      {watched && state !== 'off' && state !== 'paused' && (
        <span
          role="img"
          aria-label={t(`dashboards.view.refreshState.${state}`, { time: updatedAtMs ? new Date(updatedAtMs).toLocaleTimeString() : '-' })}
          title={t(`dashboards.view.refreshState.${state}`, { time: updatedAtMs ? new Date(updatedAtMs).toLocaleTimeString() : '-' })}
          className={`h-2.5 w-2.5 shrink-0 rounded-full ${DOT[state]}`}
          data-testid="dashboard-refresh-state"
          data-state={state}
        />
      )}
      {refresh !== '' && (
        <button
          type="button"
          aria-pressed={paused}
          aria-label={t('dashboards.view.pause')}
          title={paused ? t('dashboards.view.paused') : t('dashboards.view.pause')}
          onClick={() => onPause(!paused)}
          className="flex h-8 w-8 items-center justify-center rounded-lg border border-control bg-slate-800 text-ink hover:bg-slate-700 aria-pressed:ring-2 aria-pressed:ring-inset aria-pressed:ring-primary-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-400"
          data-testid="dashboard-pause"
        >
          {paused ? <Play aria-hidden className="h-4 w-4" /> : <Pause aria-hidden className="h-4 w-4" />}
        </button>
      )}
    </div>
  )
}
