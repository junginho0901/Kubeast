import type { ReactNode } from 'react'
import { ExternalLink } from 'lucide-react'

import { linkHost } from '@/utils/linkHost'
import { safeHttpHref } from '@/utils/safeHttpHref'

export const MENU_ITEM = 'flex w-full min-h-6 items-center gap-1 rounded-md px-2 py-1 text-left text-xs text-slate-100 hover:bg-slate-700 focus-visible:outline-2 focus-visible:outline-primary-400'

/** A data link to an address the console did not write: a menu item like the others (arrow keys, Tab and Escape reach it), in a new tab, with its host after the words; an address that is not http(s) is words only. */
export function externalItem(url: string, title: string, key: string, testId: string, close: () => void): ReactNode {
  const href = safeHttpHref(url)
  if (!href) return <span key={key} className="block px-2 py-1 text-xs text-notice-text-empty [overflow-wrap:anywhere]" title={url} data-testid="address-as-text">{title}</span>
  const host = linkHost(href, title)
  return (
    <a key={key} role="menuitem" href={href} target="_blank" rel="noopener noreferrer" className={MENU_ITEM} title={title} onClick={close} data-testid={testId} data-external="true">
      <ExternalLink aria-hidden className="h-3.5 w-3.5 shrink-0" />
      <span className="min-w-0 truncate">{title}</span>
      {host && <span className="shrink-0 text-slate-400" data-testid="link-host">({host})</span>}
    </a>
  )
}
