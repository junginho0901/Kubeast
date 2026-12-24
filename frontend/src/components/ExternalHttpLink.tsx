import type { ReactNode } from 'react'
import { ExternalLink } from '@/components/ui/icons'

import { linkHost, textOf } from '@/utils/linkHost'
import { safeHttpHref } from '@/utils/safeHttpHref'

// A link, in a new tab, to an address the console did not write, with the host it opens after its words (linkHost);
// one that is not an http or https URL is shown as words with the address on hover (safeHttpHref).
export function ExternalHttpLink({ url, children }: { url: string; children: ReactNode }) {
  const href = safeHttpHref(url)
  if (!href) {
    return <span className="inline-flex max-w-full items-center gap-1 text-fg-neutral-muted [overflow-wrap:anywhere]" title={url} data-testid="address-as-text">{children}</span>
  }
  const link = (
    <a href={href} target="_blank" rel="noreferrer noopener" className="inline-flex max-w-full items-center gap-1 rounded-sm text-fg-brand [overflow-wrap:anywhere] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stroke-focus-ring">
      <ExternalLink className="w-3.5 h-3.5 shrink-0" /> {children}
    </a>
  )
  const host = linkHost(href, textOf(children))
  if (!host) return link
  return (
    <span className="inline-flex items-center gap-1">
      {link}
      <span className="text-xs text-fg-neutral-muted" data-testid="link-host">({host})</span>
    </span>
  )
}
