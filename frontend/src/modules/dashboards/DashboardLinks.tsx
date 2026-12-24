import { useQuery } from '@tanstack/react-query'
import { ChevronDown } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Link as RouterLink } from 'react-router-dom'

import { ExternalHttpLink } from '@/components/ExternalHttpLink'

import { readList } from './api'
import { errorText } from './variableState'
import { failedNotice, useScreenNotice } from './screenNotices'
import type { Link } from './model'
import { linkTarget, withView, type LinkView } from './panels/dataLinks'

/** Most links the control row shows side by side; more are a "Links" menu. */
export const LINKS_INLINE_MAX = 3

const NO_VIEW: LinkView = { range: { from: '', to: '' }, params: new URLSearchParams() }

const CONSOLE_LINK = 'link-button [overflow-wrap:anywhere]'

/** One address link: a path of this console (a stored dashboard, or `/d/<uid>` of a Grafana one, which its page finds) is a router link, an http(s) address opens in a new tab. */
function AddressLink({ url, title, cluster, newTab, inList }: { url: string; title: string; cluster: string; newTab?: boolean; inList?: boolean }) {
  const target = linkTarget(url, cluster)
  if (target?.kind === 'console') {
    return <RouterLink to={target.path} className={inList ? 'menu-item min-h-7 py-1 [overflow-wrap:anywhere]' : CONSOLE_LINK} {...(newTab ? { target: '_blank', rel: 'noreferrer noopener' } : {})}>{title}</RouterLink>
  }
  const link = <ExternalHttpLink url={url}>{title}</ExternalHttpLink>
  return inList ? <span className="menu-item min-h-7 py-1 [&_a]:text-inherit">{link}</span> : link
}

/** A link to the dashboards that carry all its tags: the dashboards from the list, in one menu (asDropdown) or each a link. */
function TagLinks({ link, title, view, cluster, inMenu, selfId }: { link: Link; title: string; view: LinkView; cluster: string; inMenu: boolean; selfId: string }) {
  const { t } = useTranslation()
  const tags = link.tags ?? []
  const found = useQuery({
    queryKey: ['dashboards', 'list', '', tags],
    queryFn: ({ signal }) => readList({ q: undefined, tag: tags }, signal),
    retry: false,
    staleTime: 15_000,
  })
  // the dashboards of the tags other than the one this link is on (Grafana lists "other dashboards")
  const items = (found.data?.items ?? []).filter((d) => d.id !== selfId).map((d) => (
    <AddressLink key={d.id} url={withView(`/dashboards/${d.id}`, link, view)} title={d.title} cluster={cluster || d.scope.cluster} newTab={link.newTab} inList={inMenu || link.asDropdown} />
  ))
  useScreenNotice(`links:${tags.join(',')}`, found.isError ? { links_to_tags: tags, ...failedNotice(found.error) } : null)
  const body = found.isError ? <span className="text-notice-text-failed" data-testid="dashboard-tag-links-failed">{t('dashboards.view.linkedFailed', { reason: errorText(found.error) })}</span>
    : found.isSuccess && items.length === 0 ? <span className="text-notice-text-empty">{t('dashboards.view.linkedEmpty')}</span>
      : items
  if (!link.asDropdown) return <>{body}</>
  return (
    <details className="relative" data-testid="dashboard-tag-links">
      <summary className={`${inMenu ? 'menu-item justify-between' : 'btn-row flex items-center gap-1'} cursor-pointer list-none`}>
        {title}
        <ChevronDown aria-hidden className="h-3.5 w-3.5" />
      </summary>
      <div className={`menu ${inMenu ? 'static mt-1' : 'absolute right-0 z-20 mt-1'} flex max-h-[min(60vh,calc(100vh-1rem))] w-64 flex-col overflow-auto`}>{body}</div>
    </details>
  )
}

/** A dashboard's links at the right end of its control row: up to three beside each other, more in one menu. A link written from the dashboard's variables arrives written; keepTime and includeVars add the view here. */
export default function DashboardLinks({ links, view = NO_VIEW, cluster = '', selfId = '' }: { links: Link[]; view?: LinkView; cluster?: string; selfId?: string }) {
  const { t } = useTranslation()
  if (links.length === 0) return null
  const inMenu = links.length > LINKS_INLINE_MAX
  const items = links.map((l, i) => {
    const title = l.title || l.url
    return l.type === 'dashboards'
      ? <TagLinks key={`tags-${i}`} link={l} title={title || (l.tags ?? []).join(', ')} view={view} cluster={cluster} inMenu={inMenu} selfId={selfId} />
      : <AddressLink key={`${l.url}-${i}`} url={withView(l.url, l, view)} title={title} cluster={cluster} newTab={l.newTab} inList={inMenu} />
  })
  if (!inMenu) return <nav aria-label={t('dashboards.view.links')} className="flex flex-wrap items-center gap-3 text-xs" data-testid="dashboard-links">{items}</nav>
  return (
    <details className="relative text-xs" data-testid="dashboard-links">
      <summary className="btn-row flex cursor-pointer list-none items-center gap-1" data-testid="dashboard-links-menu">
        {t('dashboards.view.links')}
        <ChevronDown aria-hidden className="h-3.5 w-3.5" />
      </summary>
      <nav aria-label={t('dashboards.view.links')} className="menu absolute right-0 z-20 mt-1 flex max-h-[min(60vh,calc(100vh-1rem))] w-64 flex-col overflow-auto">
        {items}
      </nav>
    </details>
  )
}
