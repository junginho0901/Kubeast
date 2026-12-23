import { Link, useLocation } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Star } from 'lucide-react'

import type { MenuBelowProps } from '@/modules/contract'
import '../strings'
import { dashboardsApi } from '../api'
import { statusOf } from '../panelState'
import { starredNav } from './starredLines'

// Under the sidebar's Dashboards line: the person's starred dashboards, at most STARRED_NAV_MAX, and "All starred".
// One read of the person's own stars, made only while the Observability group is the open one (the cache key sits under
// the list screen's own ['dashboards','starred'], so a star turned on or off there reads it again); a service that does
// not serve stars answers 404 and nothing is drawn.
export default function StarredNav({ open }: MenuBelowProps) {
  const { t } = useTranslation()
  const { pathname } = useLocation()
  const stars = useQuery({
    queryKey: ['dashboards', 'starred', 'nav'],
    queryFn: ({ signal }) => dashboardsApi.list({ starred: true }, signal),
    enabled: open,
    retry: false,
    staleTime: 15_000,
  })
  const { lines, more } = starredNav(stars.data?.items)
  // a refusal and a failure are told apart from "no stars" (nothing drawn); a service that serves no stars (404) stays silent,
  // and stars already read stay under a failure line. Only the screen's line: the sidebar is on every screen, so it adds no chat layer of its own
  const status = stars.isError ? statusOf(stars.error) : undefined
  const unread = open && stars.isError && status !== 404 ? (status === 403 ? 'refused' : 'failed') : null
  if (!open || (lines.length === 0 && !unread)) return null
  return (
    <ul className="ml-8 space-y-0.5 border-l border-hairline pl-2" aria-label={t('dashboards.nav.starredList')} data-testid="nav-starred">
      {unread && <li className="px-3 py-1 text-xs text-notice-text-failed" data-testid={`nav-starred-${unread}`}>{t(`dashboards.nav.starred${unread === 'refused' ? 'Refused' : 'Failed'}`)}</li>}
      {lines.map((d) => {
        const href = `/dashboards/${encodeURIComponent(d.id)}`
        const here = pathname === href
        return (
          <li key={d.id}>
            <Link
              to={href}
              title={d.title}
              aria-current={here ? 'page' : undefined}
              data-testid="nav-starred-item"
              className={`flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-primary-400 ${here ? 'bg-slate-700 text-ink' : 'text-slate-300 hover:bg-slate-700/50 hover:text-ink'}`}
            >
              <Star aria-hidden className="h-3 w-3 shrink-0 fill-current" />
              <span className="min-w-0 truncate">{d.title}</span>
            </Link>
          </li>
        )
      })}
      <li>
        <Link to="/dashboards?starred=1" data-testid="nav-starred-all" className="block rounded-lg px-3 py-1.5 text-xs text-slate-400 hover:bg-slate-700/50 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-primary-400">
          {t('dashboards.nav.allStarred')}{more ? ' …' : ''}
        </Link>
      </li>
    </ul>
  )
}
