// Shaped after SEED Design's page-banner (@seed-design/css 3.7.1, Apache-2.0).
import { useContext } from 'react'
import { createPortal } from 'react-dom'
import { Callout, type CalloutProps } from './Callout'
import { PageBannerSlot } from './pageBannerSlot'

type Props = CalloutProps & {
  /** Solid is for a failure alone */
  variant?: 'weak' | 'solid'
  /** Stays at the top while the page scrolls */
  sticky?: boolean
}

/** A band across the top of a page, one a page. Warnings and failures take no onDismiss. */
export function PageBanner({ variant = 'weak', sticky = false, className = '', role = 'status', ...rest }: Props) {
  const slot = useContext(PageBannerSlot)
  const solid = variant === 'solid' && rest.tone === 'critical' ? 'page-banner-solid' : ''
  const banner = <Callout {...rest} role={role} className={['page-banner', solid, sticky ? 'sticky top-0 z-10' : '', className].filter(Boolean).join(' ')} />
  // a sticky band has to stay in the page's own scroll
  return slot && !sticky ? createPortal(banner, slot) : banner
}
