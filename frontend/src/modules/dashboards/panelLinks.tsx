// A panel's own links (Grafana's panel `links`, kept in the panel's ext): one icon beside the title. One link is followed at
// once, several are a menu. Only an address a link may lead to is offered (linkTarget): any other is left out.
import { ExternalLink } from '@/components/ui/icons'
import { Link as RouterLink } from 'react-router-dom'

import { AddressLink, LinkMenu } from './DashboardLinks'
import type { Link } from './model'
import { linkTarget, unfilledName } from './panels/dataLinks'

const BOX = 'inline-flex shrink-0 items-center rounded-sm p-0.5 text-fg-neutral-muted hover:text-fg-neutral focus-visible:outline-2 focus-visible:outline-stroke-focus-ring'

/** The links written already (variables, time); `label` names the icon and the menu. */
export default function PanelLinks({ links, cluster, label }: { links: Link[]; cluster: string; label: string }) {
  // a link with a name nothing filled is listed as text (AddressLink), never followed
  const open = links.flatMap((l) => {
    const target = linkTarget(l.url, cluster)
    return target || unfilledName(l.url) !== undefined ? [{ link: l, target }] : []
  })
  if (open.length === 0) return null
  const sole = open.length === 1 ? open[0] : undefined
  if (sole?.target) {
    const { link } = sole
    const target = sole.target
    const title = link.title || link.url
    const icon = <ExternalLink aria-hidden className="h-3.5 w-3.5" />
    if (target.kind === 'external') return <a href={target.href} target="_blank" rel="noreferrer noopener" className={BOX} title={title} aria-label={title} data-testid="panel-link">{icon}</a>
    return <RouterLink to={target.path} className={BOX} title={title} aria-label={title} data-testid="panel-link" {...(link.newTab ? { target: '_blank', rel: 'noreferrer noopener' } : {})}>{icon}</RouterLink>
  }
  return (
    <LinkMenu label={label} testId="panel-links" className="shrink-0">
      {open.map(({ link }, i) => <AddressLink key={`${link.url}-${i}`} url={link.url} title={link.title || link.url} cluster={cluster} newTab={link.newTab} inList />)}
    </LinkMenu>
  )
}
