// Shape after SEED Design's top navigation (daangn/seed-design, Apache-2.0).
import type { Ref } from 'react'
import { useTranslation } from 'react-i18next'
import BrandIcon from '@/components/BrandIcon'
import { Menu } from '@/components/ui/icons'
import { NotificationBadge } from '@/components/ui/NotificationBadge'

interface TopNavigationProps {
  menuId: string
  open: boolean
  onOpen: () => void
  buttonRef?: Ref<HTMLButtonElement>
  // access requests waiting: a dot on the menu button
  pending?: number
}

/** The bar above the page where the menu is a window (under 768 px). */
export default function TopNavigation({ menuId, open, onOpen, buttonRef, pending = 0 }: TopNavigationProps) {
  const { t } = useTranslation()
  return (
    <header className="sticky top-0 z-40 flex h-[3.5rem] items-center gap-3 border-b border-stroke-neutral-muted bg-bg-layer-default px-4" data-testid="narrow-bar">
      <button
        ref={buttonRef}
        type="button"
        aria-expanded={open}
        aria-controls={menuId}
        aria-label={t('layout.openMenu', 'Open menu')}
        aria-describedby={pending > 0 ? 'top-nav-pending' : undefined}
        data-testid="sidebar-open"
        onClick={onOpen}
        className="btn-row hit-area-40 relative p-2"
      >
        <Menu aria-hidden className="h-5 w-5" />
        {pending > 0 && <NotificationBadge dot id="top-nav-pending" data-testid="sidebar-open-dot" label={t('ui.sideNav.pending', { count: pending })} className="absolute right-1 top-1" />}
      </button>
      <BrandIcon className="h-6 w-6" />
      <span className="text-lg font-bold text-fg-neutral">Kubeast</span>
    </header>
  )
}
