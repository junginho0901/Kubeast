import { useQuery } from '@tanstack/react-query'
import { Info } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router-dom'

import { dashboardsApi } from '../api'
import type { DashboardSummary } from '../model'
import type { PanelProps } from './common'
import { DASH_LIST_EVERY_MS, dashListOptions, type SelfShown } from './listKinds'
import { dashLinkOptions, dashListHref } from './dashListLink'
import { SelfNote } from './selfRead'
import { listEvery, readState, useTell } from './selfState'

// A dashboard list panel: the dashboards the signed-in person may list (the list route's own rule: shared or theirs,
// on the clusters they may read), narrowed by the search words, tags and folder of its options, at most maxItems. It
// reads the first page of the list route once and not the whole list the list screen pages through; it asks while the
// panel is near the screen and the tab shown, every DASH_LIST_EVERY_MS, and panels with the same options share one read.
export default function DashListPanel({ panel, active = false, live, onSelf, rowEnv, fromMs, toMs }: PanelProps) {
  const { t } = useTranslation()
  const opts = dashListOptions(panel)
  // one past what is shown says whether there are more
  const params = { ...(opts.query ? { q: opts.query } : {}), ...(opts.tags.length ? { tag: opts.tags } : {}), ...(opts.folder ? { folder: [opts.folder] } : {}), limit: opts.maxItems + 1 }
  const list = useQuery({
    queryKey: ['dashboards', 'dashlist', params],
    queryFn: ({ signal }) => dashboardsApi.list(params, signal),
    enabled: active,
    refetchInterval: listEvery(DASH_LIST_EVERY_MS, live),
    retry: false,
    staleTime: DASH_LIST_EVERY_MS / 2,
  })
  const items = list.data?.items.slice(0, opts.maxItems)
  const shown: SelfShown = readState({ active, loading: list.isLoading, error: list.error, items: items?.length })
  useTell(onSelf, shown)

  if (list.error) {
    const refused = shown.state === 'refused'
    return (
      <SelfNote tone={shown.state === 'limited' ? 'quiet' : 'failed'} text={refused ? t('dashboards.lists.refused', { reason: shown.reason }) : t('dashboards.lists.failed', { reason: shown.reason })} testId="dashlist-error">
        {!refused && <button type="button" className="btn-row" onClick={() => void list.refetch()} data-testid="dashlist-retry">{t('dashboards.issue.retry')}</button>}
      </SelfNote>
    )
  }
  if (!items) return <p className="text-xs text-slate-400" data-testid="panel-waiting">{active ? t('dashboards.panel.loading') : ''}</p>
  if (items.length === 0) return <SelfNote tone="quiet" text={panel.fieldDefaults?.noValue || t('dashboards.lists.dashboards.none')} testId="dashlist-none" />
  const link = dashLinkOptions(panel.options)
  const vars = rowEnv?.variableNames?.map((name) => ({ name, values: rowEnv.current?.(name) ?? [] })) ?? []
  const hrefOf = (id: string) => dashListHref(id, link, { fromMs: fromMs ?? 0, toMs: toMs ?? 0 }, vars)
  return <DashRows items={items} more={(list.data?.items.length ?? 0) > items.length || !!list.data?.more} hrefOf={hrefOf} />
}

/** The rows of a dashboard list: the title (a link, which carries the viewing dashboard's time range and variables when the panel's options ask), its folder and tags. */
export function DashRows({ items, more, hrefOf }: { items: DashboardSummary[]; more: boolean; hrefOf?: (id: string) => string }) {
  const { t } = useTranslation()
  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="dashlist-panel">
      <ul className="min-h-0 flex-1 divide-y divide-hairline overflow-auto text-xs">
        {items.map((d) => (
          <li key={d.id} data-testid="dashlist-row">
            <Link to={hrefOf ? hrefOf(d.id) : `/dashboards/${encodeURIComponent(d.id)}`} className="flex min-h-8 min-w-0 items-center gap-2 rounded-sm px-1 py-1 hover:bg-slate-700 focus-visible:outline-2 focus-visible:outline-primary-400">
              <span className="min-w-0 truncate text-ink">{d.title || d.name}</span>
              {d.description && <span className="shrink-0 text-slate-400" title={d.description} data-testid="dashlist-description"><Info aria-hidden className="h-3.5 w-3.5" /></span>}
              {d.folder && <span className="shrink-0 text-slate-400">{d.folder}</span>}
              <span className="flex-1" />
              {d.tags.length > 0 && <span className="min-w-0 truncate text-slate-400">{d.tags.join(', ')}</span>}
            </Link>
          </li>
        ))}
      </ul>
      {more && <p className="pt-1 text-xs text-slate-400" data-testid="dashlist-more">{t('dashboards.lists.dashboards.more', { shown: items.length })}</p>}
    </div>
  )
}
