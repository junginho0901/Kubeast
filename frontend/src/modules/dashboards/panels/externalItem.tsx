import type { ReactNode } from 'react'
import { ExternalLink } from '@/components/ui/icons'
import { MenuItem } from '@/components/ui/Menu'

import { linkHost } from '@/utils/linkHost'
import { safeHttpHref } from '@/utils/safeHttpHref'

/** The dense row of a value's menu. */
export const VALUE_ROW = 'min-h-6 gap-1 px-2 py-1 text-xs'

/** A data link to an address the console did not write: a menu item like the others (arrow keys, Tab and Escape reach it), in a new tab, with its host after the words; an address that is not http(s) is words only. */
export function externalItem(url: string, title: string, key: string, testId: string, close: () => void): ReactNode {
  const href = safeHttpHref(url)
  if (!href) return <span key={key} className="block px-2 py-1 text-xs text-fg-neutral-muted [overflow-wrap:anywhere]" title={url} data-testid="address-as-text">{title}</span>
  const host = linkHost(href, title)
  return (
    <MenuItem key={key} plain href={href} newTab className={VALUE_ROW} title={title} onSelect={close} closeOnSelect={false} testId={testId} data={{ 'data-external': 'true' }}>
      <ExternalLink aria-hidden className="h-3.5 w-3.5 shrink-0" />
      <span className="min-w-0 truncate">{title}</span>
      {host && <span className="shrink-0 text-fg-neutral-muted" data-testid="link-host">({host})</span>}
    </MenuItem>
  )
}
