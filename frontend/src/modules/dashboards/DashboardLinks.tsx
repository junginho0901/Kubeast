import { useId, useRef, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ChevronDown, CircleHelp, Cloud, ExternalLink, FileText, Info, LayoutDashboard, Zap } from '@/components/ui/icons'
import { useTranslation } from 'react-i18next'

import { ActionButton } from '@/components/ui/ActionButton'
import { LinkButton } from '@/components/ui/LinkButton'
import { Menu, MenuItem, MenuLabel } from '@/components/ui/Menu'
import { ExternalHttpLink } from '@/components/ExternalHttpLink'
import { linkHost } from '@/utils/linkHost'
import { safeHttpHref } from '@/utils/safeHttpHref'

import { readList } from './api'
import { errorText } from './variableState'
import { failedNotice, useScreenNotice } from './screenNotices'
import type { Link } from './model'
import { linkTarget, unfilledName, withView, type LinkView } from './panels/dataLinks'

/** Most links the control row shows side by side; more are a "Links" menu. */
export const LINKS_INLINE_MAX = 3

// Grafana's link icons; its default, "external link", adds none (an outside address is marked as one already)
const ICONS: Record<string, typeof Info> = { dashboard: LayoutDashboard, question: CircleHelp, info: Info, bolt: Zap, doc: FileText, cloud: Cloud }

const NO_VIEW: LinkView = { range: { from: '', to: '' }, params: new URLSearchParams() }

// a long name takes two lines in the menu before it is cut
const rowTitle = (title: string) => <span className="min-w-0 line-clamp-2 [overflow-wrap:anywhere]">{title}</span>

/** One address link: a path of this console (a stored dashboard, or `/d/<uid>` of a Grafana one, which its page finds) is a router link, an http(s) address opens in a new tab. */
export function AddressLink({ url, title, cluster, newTab, inList }: { url: string; title: string; cluster: string; newTab?: boolean; inList?: boolean }) {
  const target = linkTarget(url, cluster)
  if (target?.kind === 'console') {
    if (inList) return <MenuItem to={target.path} newTab={newTab} className="min-h-7 py-1" plain>{rowTitle(title)}</MenuItem>
    return <LinkButton to={target.path} className="[overflow-wrap:anywhere]" {...(newTab ? { target: '_blank', rel: 'noreferrer noopener' } : {})}>{title}</LinkButton>
  }
  // a name nothing filled: text that says which, never an address
  const unfilled = unfilledName(url)
  if (unfilled !== undefined) return inList ? <MenuItem disabled title={unfilled} className="min-h-7 py-1" testId="address-as-text" plain>{rowTitle(title)}</MenuItem> : <span title={unfilled} data-testid="address-as-text">{title}</span>
  if (!inList) return <ExternalHttpLink url={url}>{title}</ExternalHttpLink>
  const href = safeHttpHref(url)
  if (!href) return <MenuItem disabled title={url} className="min-h-7 py-1" testId="address-as-text" plain>{rowTitle(title)}</MenuItem>
  const host = linkHost(href, title)
  return <MenuItem href={href} newTab className="min-h-7 py-1" icon={<ExternalLink aria-hidden className="h-3.5 w-3.5" />} hint={host ? <span data-testid="link-host">({host})</span> : undefined} plain>{rowTitle(title)}</MenuItem>
}

/** A button that opens links as a menu. The rows stay in the page while it is closed, so what they read is read with the dashboard. */
export function LinkMenu({ label, testId, buttonTestId, className = '', children }: { label: string; testId: string; buttonTestId?: string; className?: string; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const listId = useId()
  return (
    <div className={`relative text-xs ${className}`} data-testid={testId}>
      <ActionButton ref={button} size="xsmall" aria-haspopup="menu" aria-expanded={open} aria-controls={listId} onClick={() => setOpen((o) => !o)} suffixIcon={<ChevronDown aria-hidden className="h-3.5 w-3.5" />} data-testid={buttonTestId}>
        {label}
      </ActionButton>
      <Menu keepMounted open={open} id={listId} aria-label={label} anchorRef={button} align="end" onClose={(back) => { if (back) button.current?.focus({ preventScroll: true }); setOpen(false) }} className="w-64">{children}</Menu>
    </div>
  )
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
  const body = found.isError ? <span className="text-fg-critical" data-testid="dashboard-tag-links-failed">{t('dashboards.view.linkedFailed', { reason: errorText(found.error) })}</span>
    : found.isSuccess && items.length === 0 ? <span className="text-fg-neutral-muted">{t('dashboards.view.linkedEmpty')}</span>
      : items
  if (!link.asDropdown) return <>{body}</>
  // a menu holds no second menu: inside the links menu the tag's dashboards are a named group of it
  if (inMenu) return <div role="group" aria-label={title} data-testid="dashboard-tag-links"><MenuLabel>{title}</MenuLabel>{body}</div>
  return <LinkMenu label={title} testId="dashboard-tag-links">{body}</LinkMenu>
}

/** A dashboard's links at the right end of its control row: up to three beside each other, more in one menu. A link written from the dashboard's variables arrives written; keepTime and includeVars add the view here. */
export default function DashboardLinks({ links, looks, view = NO_VIEW, cluster = '', selfId = '', className = '' }: { links: Link[]; looks?: { icon?: string; tooltip?: string }[]; view?: LinkView; cluster?: string; selfId?: string; className?: string }) {
  const { t } = useTranslation()
  if (links.length === 0) return null
  const inMenu = links.length > LINKS_INLINE_MAX
  const items = links.map((l, i) => {
    const title = l.title || l.url
    const link = l.type === 'dashboards'
      ? <TagLinks key={`tags-${i}`} link={l} title={title || (l.tags ?? []).join(', ')} view={view} cluster={cluster} inMenu={inMenu} selfId={selfId} />
      : <AddressLink key={`${l.url}-${i}`} url={withView(l.url, l, view)} title={title} cluster={cluster} newTab={l.newTab} inList={inMenu} />
    const { icon, tooltip } = looks?.[i] ?? {}
    if (!icon && !tooltip) return link
    const Icon = icon ? ICONS[icon] : undefined
    // a menu holds its rows alone: there the description is the group's name
    if (inMenu) return <div key={`look-${i}`} role="group" aria-label={tooltip ?? title} title={tooltip} data-testid="dashboard-link-look">{link}</div>
    return <span key={`look-${i}`} className="inline-flex items-center gap-1" title={tooltip} data-testid="dashboard-link-look">{Icon && <Icon aria-hidden className="h-3.5 w-3.5 shrink-0" />}{link}</span>
  })
  if (!inMenu) return <nav aria-label={t('dashboards.view.links')} className={`flex flex-wrap items-center gap-3 text-xs ${className}`} data-testid="dashboard-links">{items}</nav>
  return <LinkMenu className={className} label={t('dashboards.view.links')} testId="dashboard-links" buttonTestId="dashboard-links-menu">{items}</LinkMenu>
}
