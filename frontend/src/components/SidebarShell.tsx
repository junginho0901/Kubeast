import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { X } from '@/components/ui/icons'
import { useTranslation } from 'react-i18next'
import { firstFocus } from '@/utils/focusables'
import { layoutLengths, menuKeyDown, pressClosesMenu, readSidebarChoice, saveSidebarChoice, setMenuWindowOpen, showCurrentItem, SIDEBAR_ID, useNarrowScreen, useRailScreen } from '@/utils/narrowSidebar'
import { SideNavigationContext } from '@/components/ui/sideNavigationContext'
import TopNavigation from '@/components/ui/TopNavigation'
import { IconButton } from '@/components/ui/IconButton'
import { SIDEBAR_MOVES, SIDEBAR_PANEL } from '@/components/ui/sidebarClasses'

interface SidebarShellProps {
  // a kiosk draws no sidebar, wide or narrow
  kiosk: boolean
  // the address (path and query): the menu closes when it changes
  place: string
  // the menu's content: the brand, the cluster picker, the groups, the account box
  sidebar: ReactNode
  // the page
  children: ReactNode
  // access requests waiting: a dot on the narrow bar's menu button
  pending?: number
}

const WIDE_PANEL = 'fixed inset-y-0 left-0 bg-bg-layer-default border-r border-stroke-neutral-muted'
const NARROW_PANEL = 'fixed inset-y-0 left-0 z-1360 w-[16rem] max-w-[85vw] border-r border-stroke-neutral-muted bg-bg-layer-default shadow-xl'

// From 768 px up the sidebar is a fixed bar and the page sits right of it: 16 rem from 1280 up, an icon rail under that,
// unless the person chose one. Under 768 the page has the whole width, a bar on top holds the button that opens the menu,
// and the menu is a window over the page: a dim layer behind it (a press closes), a close button, Escape closes, the focus
// moves into it and stays there, and goes back to the button on close; the page behind it and the layers beside the page
// are inert, and the floating chat's shortcut is off. The layers sit above the floating chat (z 1300) and below a window
// opened with a fixed layer (1400). One tree for every width and for a kiosk: the sidebar, the page and the dim layer keep
// their places, so the page's screens are not drawn again (and their unsaved state kept) when the width changes.
export default function SidebarShell({ kiosk, place, sidebar, children, pending }: SidebarShellProps) {
  const { t } = useTranslation()
  const narrow = useNarrowScreen()
  const rail = useRailScreen()
  // read before the first draw, so the bar does not jump from one width to another
  const [choice, setChoice] = useState(readSidebarChoice)
  // the width moves only on a press of the button, not on a window resize
  const [pressed, setPressed] = useState(false)
  const collapsed = !narrow && (choice ? choice === 'collapsed' : rail)
  const toggle = () => {
    const next = collapsed ? 'expanded' : 'collapsed'
    saveSidebarChoice(next)
    setChoice(next)
    setPressed(true)
  }
  const [asked, setAsked] = useState(false)
  const [seenPlace, setSeenPlace] = useState(place)
  // widening the window past the breakpoint lets the window go: it is not open again when the window narrows
  if (!narrow && asked) setAsked(false)
  // another address (a link, back, forward, a cluster picked): the menu has done its work
  if (place !== seenPlace) {
    setSeenPlace(place)
    if (asked) setAsked(false)
  }
  const open = narrow && !kiosk && asked
  const panel = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const wasOpen = useRef(false)

  useEffect(() => {
    if (open) {
      if (panel.current) {
        firstFocus(panel.current)?.focus()
        showCurrentItem(panel.current)
      }
    } else if (wasOpen.current && button.current?.isConnected) {
      button.current.focus()
    }
    wasOpen.current = open
    setMenuWindowOpen(open)
    return () => setMenuWindowOpen(false)
  }, [open])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => menuKeyDown(e, panel.current, document.activeElement, () => setAsked(false))
    // bubble: a list inside the menu (the cluster picker) hears Escape first, in capture, and closes alone
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open])

  // the lengths the rest of the page reads: the bar above main (screens sized to the window take it off, scroll-padding-top)
  // and the sidebar beside it (the cluster switch bar starts after it)
  useLayoutEffect(() => {
    const style = typeof document !== 'undefined' ? document.documentElement?.style : undefined
    if (!style) return
    const { bar, sidebar: side } = layoutLengths(narrow, kiosk, collapsed)
    style.setProperty('--app-bar-h', bar)
    style.setProperty('--app-sidebar-w', side)
    return () => {
      style.removeProperty('--app-bar-h')
      style.removeProperty('--app-sidebar-w')
    }
  }, [narrow, kiosk, collapsed])

  const bar = narrow && !kiosk
  return (
    <>
      {!kiosk && (
        <div
          ref={panel}
          id={SIDEBAR_ID}
          role={open ? 'dialog' : undefined}
          aria-modal={open ? 'true' : undefined}
          aria-label={open ? t('layout.menuWindow', 'Main menu') : undefined}
          hidden={narrow && !open ? true : undefined}
          data-testid={narrow ? 'sidebar-panel' : undefined}
          onClick={narrow ? (e) => { if (pressClosesMenu(e)) setAsked(false) } : undefined}
          className={narrow ? NARROW_PANEL : `${SIDEBAR_PANEL} ${WIDE_PANEL} ${collapsed ? 'w-[3.15rem]' : 'w-[16rem]'}${pressed ? SIDEBAR_MOVES : ''}`}
        >
          {narrow && (
            <IconButton
              aria-label={t('layout.closeMenu', 'Close menu')}
              data-testid="sidebar-close"
              onClick={() => setAsked(false)}
              hitArea
              className="absolute right-2 top-2 z-10"
              icon={<X aria-hidden className="h-4 w-4" />}
            />
          )}
          <SideNavigationContext value={{ collapsed, canToggle: !narrow, toggle }}>{sidebar}</SideNavigationContext>
        </div>
      )}
      <div
        inert={open ? true : undefined}
        data-testid={narrow ? 'narrow-page' : undefined}
        className={kiosk || narrow ? '' : `${collapsed ? 'pl-[3.15rem]' : 'pl-[16rem]'}${pressed ? SIDEBAR_MOVES : ''}`}
      >
        {bar && <TopNavigation menuId={SIDEBAR_ID} open={open} buttonRef={button} onOpen={() => setAsked(true)} pending={pending} />}
        {children}
      </div>
      {open && (
        <div
          aria-hidden="true"
          data-testid="sidebar-scrim"
          className="fixed inset-0 z-1350 bg-bg-overlay"
          onClick={() => setAsked(false)}
        />
      )}
    </>
  )
}
