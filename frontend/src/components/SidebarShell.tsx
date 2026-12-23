import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Menu, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { firstFocus } from '@/utils/focusables'
import { layoutLengths, menuKeyDown, pressClosesMenu, setMenuWindowOpen, showCurrentItem, SIDEBAR_ID, useNarrowScreen } from '@/utils/narrowSidebar'

interface SidebarShellProps {
  // a kiosk draws no sidebar, wide or narrow
  kiosk: boolean
  // the address (path and query): the menu closes when it changes
  place: string
  // the menu's content: the brand, the cluster picker, the groups, the account box
  sidebar: ReactNode
  // the page
  children: ReactNode
}

const WIDE_PANEL = 'fixed inset-y-0 left-0 w-64 bg-slate-800 border-r border-hairline'
const NARROW_PANEL = 'fixed inset-y-0 left-0 z-1360 w-64 max-w-[85vw] border-r border-hairline bg-slate-800 shadow-xl'

// From 1024 px up the sidebar is the fixed 16 rem bar and the page sits right of it. Under that the page has the whole
// width, a bar on top holds the button that opens the menu, and the menu is a window over the page: a dim layer behind it
// (a press closes), a close button, Escape closes, the focus moves into it and stays there, and goes back to the button
// on close; the page behind it and the layers beside the page are inert, and the floating chat's shortcut is off. The
// layers sit above the floating chat (z 1300) and below a window opened with a fixed layer (1400).
// One tree for every width and for a kiosk: the sidebar, the page and the dim layer keep their places, so the page's
// screens are not drawn again (and their unsaved state kept) when the window crosses 1024 px or a kiosk is turned on.
export default function SidebarShell({ kiosk, place, sidebar, children }: SidebarShellProps) {
  const { t } = useTranslation()
  const narrow = useNarrowScreen()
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
    const { bar, sidebar: side } = layoutLengths(narrow, kiosk)
    style.setProperty('--app-bar-h', bar)
    style.setProperty('--app-sidebar-w', side)
    return () => {
      style.removeProperty('--app-bar-h')
      style.removeProperty('--app-sidebar-w')
    }
  }, [narrow, kiosk])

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
          className={narrow ? NARROW_PANEL : WIDE_PANEL}
        >
          {narrow && (
            <button
              type="button"
              aria-label={t('layout.closeMenu', 'Close menu')}
              data-testid="sidebar-close"
              onClick={() => setAsked(false)}
              className="hit-area-40 absolute right-2 top-2 z-10 rounded-lg border border-control p-1.5 text-slate-200 hover:bg-slate-700/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-400"
            >
              <X aria-hidden className="h-4 w-4" />
            </button>
          )}
          {sidebar}
        </div>
      )}
      <div
        inert={open ? true : undefined}
        data-testid={narrow ? 'narrow-page' : undefined}
        className={kiosk || narrow ? '' : 'pl-64'}
      >
        {bar && (
          <header className="sticky top-0 z-40 flex h-14 items-center gap-3 border-b border-hairline bg-slate-800 px-4" data-testid="narrow-bar">
            <button
              ref={button}
              type="button"
              aria-expanded={open}
              aria-controls={SIDEBAR_ID}
              aria-label={t('layout.openMenu', 'Open menu')}
              data-testid="sidebar-open"
              onClick={() => setAsked(true)}
              className="hit-area-40 rounded-lg border border-control p-2 text-slate-200 hover:bg-slate-700/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-400"
            >
              <Menu aria-hidden className="h-5 w-5" />
            </button>
            <img src="/icon.svg" alt="" className="h-6 w-6" />
            <span className="text-lg font-bold text-ink">Kubeast</span>
          </header>
        )}
        {children}
      </div>
      {open && (
        <div
          aria-hidden="true"
          data-testid="sidebar-scrim"
          className="fixed inset-0 z-1350 bg-black/50"
          onClick={() => setAsked(false)}
        />
      )}
    </>
  )
}
