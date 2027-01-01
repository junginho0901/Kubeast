// Shape after SEED Design's side navigation (daangn/seed-design, Apache-2.0).
import { Component, Suspense, useEffect, useLayoutEffect, useRef, useState, type ComponentType, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { BetaTag } from '@/components/BetaTag'
import {
  Activity, Box, GitBranch, HardDrive, Layers, LayoutDashboard, Microchip, Network, Package, PanelLeftClose, PanelLeftOpen,
  Server, Settings, ShieldCheck, SlidersHorizontal, Waypoints,
} from '@/components/ui/icons'
import { NotificationBadge } from '@/components/ui/NotificationBadge'
import { useScrollEdges } from '@/components/ui/useScrollEdges'
import { SIDEBAR_ID } from '@/utils/narrowSidebar'
import { useSideNavigation } from './sideNavigationContext'

type Icon = ComponentType<{ className?: string }>

export interface SideNavigationItem {
  href: string
  name: string
  icon?: Icon
  current: boolean
  badge?: number
  tag?: string
  testId?: string
  // may be lazy: drawn in a place of its own (BelowPlace), so neither fetching its code nor its failure takes the screen away
  below?: ComponentType<{ open: boolean }>
}

export interface SideNavigationGroup {
  id: string
  label: string
  tag?: string
  items: SideNavigationItem[]
}

const GROUP_ICONS: Record<string, Icon> = {
  core: LayoutDashboard, cluster: Server, workloads: Box, storage: HardDrive, network: Network, gateway: Waypoints,
  gpu: Microchip, security: ShieldCheck, configuration: SlidersHorizontal, helm: Package, gitops: GitBranch,
  customResources: Layers, admin: Settings, observability: Activity,
}

// A line may break where the words of a kind name meet (MutatingWebhook|Configurations)
const breakableName = (name: string) =>
  name.split(/(?<=\p{Ll})(?=\p{Lu})/u).flatMap((part, i) => (i === 0 ? [part] : [<wbr key={i} />, part]))

const FLYOUT_ID = 'sidenav-flyout'
// the depth of the list's fade at either end (.scroll-fog)
const FOG_BEFORE_PX = 20
const FOG_AFTER_PX = 40
const HOVER_CLOSE_MS = 150

function ItemLink({ item, className, testId, onClick }: { item: SideNavigationItem; className: string; testId?: string; onClick?: () => void }) {
  const Icon = item.icon
  return (
    <Link
      to={item.href}
      data-testid={testId}
      title={item.name}
      aria-current={item.current ? 'page' : undefined}
      onClick={onClick}
      className={`relative flex items-center gap-2 rounded-lg text-sm transition-colors motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-stroke-focus-ring ${className} ${item.current ? 'bg-bg-neutral-weak text-fg-neutral sidebar-selected' : 'text-fg-neutral-muted hover:bg-bg-neutral-weak/50 hover:text-fg-neutral'}`}
    >
      {/* shrink-0: a long name squeezed the icon; a long kind name wraps at its word joins instead of running out of the bar */}
      {Icon && <Icon className="h-5 w-5 shrink-0" />}
      <span className="sidenav-name min-w-0 break-words font-medium">{breakableName(item.name)}</span>
      {item.tag && <BetaTag label={item.tag} />}
      {item.badge ? <NotificationBadge tone="pending" count={item.badge} className="ml-auto" data-testid={testId ? `${testId}-badge` : undefined} /> : null}
    </Link>
  )
}

interface SideNavigationProps {
  brand: ReactNode
  title: string
  tagline: string
  // between the header and the groups (cluster picker, Go to)
  top?: ReactNode
  footer?: ReactNode
  groups: SideNavigationGroup[]
  openGroups: Record<string, boolean>
  onToggleGroup: (id: string) => void
}

type Flyout = { id: string; anchor: number; pinned: boolean; focus: boolean }

const links = (root: HTMLElement | null) => Array.from(root?.querySelectorAll<HTMLElement>('a[href]') ?? [])

// The lines under an entry: empty while their code is on its way, one line where it could not be read or drawn. Nothing
// above the sidebar holds an error, so one thrown here would take the whole console off the page.
class BelowPlace extends Component<{ failed: string; children: ReactNode }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  render() {
    if (this.state.failed) return <p className="ml-8 px-3 py-1 text-xs text-fg-critical" data-testid="sidenav-below-failed">{this.props.failed}</p>
    return <Suspense fallback={null}>{this.props.children}</Suspense>
  }
}

export default function SideNavigation({ brand, title, tagline, top, footer, groups, openGroups, onToggleGroup }: SideNavigationProps) {
  const { t } = useTranslation()
  const { collapsed, canToggle, toggle } = useSideNavigation()
  const { pathname, search } = useLocation()
  const place = pathname + search
  const [asked, setFlyout] = useState<Flyout | null>(null)
  const [seen, setSeen] = useState({ place, collapsed })
  if (seen.place !== place || seen.collapsed !== collapsed) {
    setSeen({ place, collapsed })
    if (asked) setFlyout(null)
  }
  const [scrolled, setScrolled] = useState(false)
  const nav = useRef<HTMLElement>(null)
  useScrollEdges(nav)
  const flyoutBox = useRef<HTMLDivElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const flyout = collapsed ? asked : null
  const flyGroup = flyout ? groups.find((g) => g.id === flyout.id) : undefined

  const keepOpen = () => clearTimeout(timer.current)
  const close = () => {
    keepOpen()
    setFlyout(null)
  }
  useEffect(() => () => clearTimeout(timer.current), [])

  // a press of the fold button leaves the focus on it
  const fold = useRef<HTMLButtonElement>(null)
  const folded = useRef(false)
  useEffect(() => {
    if (folded.current) fold.current?.focus()
    folded.current = false
  }, [collapsed])

  const trigger = (id: string) => nav.current?.querySelector<HTMLElement>(`[data-group="${id}"]`) ?? null

  const openFlyout = (id: string, el: HTMLElement, pinned: boolean, focus: boolean) => {
    keepOpen()
    const anchor = el.getBoundingClientRect?.().top ?? 0
    setFlyout((prev) => ({ id, anchor, pinned: pinned || (prev?.id === id && prev.pinned), focus }))
  }

  const leave = () => {
    keepOpen()
    timer.current = setTimeout(() => {
      setFlyout((prev) => (prev?.pinned || flyoutBox.current?.contains(document.activeElement) ? prev : null))
    }, HOVER_CLOSE_MS)
  }

  // the panel stays on screen for a group near the bottom; the focus goes in only when asked for
  useLayoutEffect(() => {
    const box = flyoutBox.current
    if (!box || !flyout) return
    const height = box.offsetHeight
    if (height && box.style) box.style.top = `${Math.max(8, Math.min(flyout.anchor, window.innerHeight - height - 8))}px`
    if (flyout.focus) (links(box).find((a) => a.getAttribute('aria-current') === 'page') ?? links(box)[0])?.focus()
  }, [flyout])

  const flyoutId = flyout?.id
  useEffect(() => {
    if (!flyoutId) return
    const inside = (node: Node | null) => !!node && (!!flyoutBox.current?.contains(node) || !!trigger(flyoutId)?.contains(node))
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing) return
      e.stopPropagation()
      if (inside(document.activeElement)) trigger(flyoutId)?.focus()
      setFlyout(null)
    }
    const onPress = (e: MouseEvent) => { if (!inside(e.target as Node)) setFlyout(null) }
    document.addEventListener('keydown', onKey, true)
    document.addEventListener('mousedown', onPress)
    return () => {
      document.removeEventListener('keydown', onKey, true)
      document.removeEventListener('mousedown', onPress)
    }
  }, [flyoutId])

  // The list opens at its top and stays there while the chosen entry (the rail: its group) is clear there. If not, it is
  // scrolled as little as that takes, which also leaves its group's name clear whenever the two fit together; other
  // names lie where they fall. It is placed again as the list changes size (groups folding, entries arriving), until
  // the person takes the list in hand. Only the list is scrolled: scrollIntoView would also scroll the folding boxes
  // around the entry.
  const currentGroup = groups.find((g) => g.items.some((i) => i.current))?.id
  const currentHref = groups.flatMap((g) => g.items).find((i) => i.current)?.href
  const following = useRef(true)
  const taken = useRef(false)
  const letGo = () => { following.current = false; taken.current = true }
  useEffect(() => { following.current = true }, [collapsed, currentHref])
  useEffect(() => {
    const box = nav.current
    if (!box) return
    const show = () => {
      if (!following.current) return
      const chosen = collapsed ? currentGroup && trigger(currentGroup) : box.querySelector?.<HTMLElement>('a[aria-current="page"]')
      const view = box.getBoundingClientRect?.()
      if (!chosen || !view?.height) return
      // edges measured in the list's content, whatever it is scrolled to now
      const place = (el: Element) => {
        const at = el.getBoundingClientRect()
        const top = at.top - view.top + box.scrollTop
        return { top, bottom: top + at.bottom - at.top }
      }
      const entry = place(chosen)
      const need = Math.max(0, entry.bottom - (view.height - FOG_AFTER_PX))
      // after the person has had the list, an entry still clear is left where it is
      if (taken.current && entry.bottom - box.scrollTop <= view.height - FOG_AFTER_PX && entry.top - box.scrollTop >= (box.scrollTop > 0 ? FOG_BEFORE_PX : 0)) return
      box.scrollTop = need
    }
    show()
    if (typeof ResizeObserver === 'undefined') return
    const sizes = new ResizeObserver(show)
    for (const el of [box, ...Array.from(box.children ?? [])]) sizes.observe(el)
    return () => sizes.disconnect()
  })

  const onRailKey = (e: ReactKeyboardEvent<HTMLButtonElement>, id: string) => {
    if (e.key === 'ArrowRight') {
      e.preventDefault()
      openFlyout(id, e.currentTarget, true, true)
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      close()
      const at = groups.findIndex((g) => g.id === id) + (e.key === 'ArrowDown' ? 1 : -1)
      trigger(groups[(at + groups.length) % groups.length].id)?.focus()
    }
  }

  const onFlyoutKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowLeft') {
      e.preventDefault()
      if (flyout) trigger(flyout.id)?.focus()
      close()
      return
    }
    const all = links(flyoutBox.current)
    const at = all.indexOf(document.activeElement as HTMLElement)
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: all.length - 1 }[e.key]
    if (to === undefined || all.length === 0) return
    e.preventDefault()
    all[(to + all.length) % all.length]?.focus()
  }

  // the focus moved to something that is neither the panel nor its button (a press on nothing names none)
  const onBlur = (e: { relatedTarget: EventTarget | null }) => {
    const next = e.relatedTarget as Node | null
    if (flyout && next && !flyoutBox.current?.contains(next) && !trigger(flyout.id)?.contains(next)) close()
  }

  return (
    <div className="flex h-full flex-col" data-collapsed={collapsed ? 'true' : undefined}>
      <div className={`flex shrink-0 items-center border-b border-stroke-neutral-muted ${collapsed ? 'flex-col justify-center gap-1 py-2' : 'min-h-16 gap-3 pl-6 pr-2'}`}>
        {brand}
        {!collapsed && (
          <div className="min-w-0 flex-1">
            {/* not an <h1>: the page title is the one heading of each screen */}
            <p className="text-xl font-bold text-fg-neutral">{title}</p>
            <p className="text-xs text-fg-neutral-muted">{tagline}</p>
          </div>
        )}
        {canToggle && (
          <button
            ref={fold}
            type="button"
            data-testid="sidebar-collapse"
            aria-expanded={!collapsed}
            aria-controls={SIDEBAR_ID}
            aria-label={t(collapsed ? 'ui.sideNav.expand' : 'ui.sideNav.collapse')}
            title={t(collapsed ? 'ui.sideNav.expand' : 'ui.sideNav.collapse')}
            onClick={() => { folded.current = true; toggle() }}
            className="btn-icon"
          >
            {collapsed ? <PanelLeftOpen aria-hidden className="h-5 w-5" /> : <PanelLeftClose aria-hidden className="h-5 w-5" />}
          </button>
        )}
      </div>

      {top}

      {/* min-h-0: a flex child defaults to min-height:auto, so without it the nav grows
          past the sidebar and the ADMIN items end up under the account box */}
      <nav
        ref={nav}
        data-testid="sidebar-nav"
        data-scrolled={scrolled ? 'true' : undefined}
        onScroll={(e) => {
          setScrolled(e.currentTarget.scrollTop > 0)
          if (flyout) close()
        }}
        onBlur={onBlur}
        onWheel={letGo}
        onTouchStart={letGo}
        onPointerDown={letGo}
        onKeyDown={letGo}
        // the focus coming in (Tab from outside) scrolls the list too
        onFocus={letGo}
        data-axis="y"
        className={`scroll-fog sidenav-content min-h-0 flex-1 space-y-1.5 overflow-y-auto py-4 ${collapsed ? 'px-1' : 'px-4'}`}
      >
        {groups.map((group) => {
          const GroupIcon = GROUP_ICONS[group.id] ?? group.items[0]?.icon ?? Box
          const current = group.id === currentGroup
          const waiting = group.items.reduce((n, i) => n + (i.badge ?? 0), 0)
          return (
            <div key={group.label} className={`space-y-0.5 border-t border-stroke-neutral-muted first:border-t-0 first:pt-0 ${collapsed ? 'pt-1' : 'pt-1.5'}`}>
              {collapsed ? (
                <button
                  type="button"
                  data-group={group.id}
                  aria-haspopup="true"
                  aria-expanded={flyout?.id === group.id}
                  aria-controls={flyout?.id === group.id ? FLYOUT_ID : undefined}
                  aria-current={current ? 'true' : undefined}
                  onClick={(e) => {
                    if (flyout?.id === group.id && flyout.pinned) close()
                    else openFlyout(group.id, e.currentTarget, true, e.detail === 0)
                  }}
                  onMouseEnter={(e) => openFlyout(group.id, e.currentTarget, false, false)}
                  onMouseLeave={leave}
                  onKeyDown={(e) => onRailKey(e, group.id)}
                  className={`sidenav-rail-item ${current ? 'sidebar-selected bg-bg-neutral-weak text-fg-neutral' : 'text-fg-neutral-muted'}`}
                >
                  <GroupIcon className="h-5 w-5 shrink-0" />
                  <span className="sr-only">{group.label}</span>
                  {waiting > 0 && <NotificationBadge dot label={t('ui.sideNav.pending', { count: waiting })} className="absolute right-1.5 top-1.5" />}
                </button>
              ) : (
                <button
                  type="button"
                  aria-expanded={!!openGroups[group.id]}
                  aria-controls={`sidenav-group-${group.id}`}
                  onClick={() => onToggleGroup(group.id)}
                  className={`flex w-full items-center rounded-lg px-4 py-1.5 text-[13px] font-bold transition-colors motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-stroke-focus-ring ${openGroups[group.id] ? 'text-fg-neutral-muted' : 'text-fg-neutral-subtle hover:text-fg-neutral-muted'}`}
                >
                  <span>{group.label}</span>
                  {group.tag && <span className="ml-2"><BetaTag label={group.tag} /></span>}
                </button>
              )}
              {/* the links stay in the document on the rail too, unseen; a folded group's take no focus */}
              <div
                id={`sidenav-group-${group.id}`}
                inert={!collapsed && !openGroups[group.id]}
                className={collapsed ? 'hidden' : `grid transition-[grid-template-rows,opacity] motion-reduce:transition-none duration-200 ease-out ${openGroups[group.id] ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'}`}
              >
                <div className="overflow-hidden">
                  <div className="space-y-1">
                    {group.items.map((item) => {
                      const Below = item.below
                      return (
                        <div key={item.href} className="space-y-0.5">
                          <ItemLink item={item} testId={item.testId} className="py-2.5 pl-6 pr-2" />
                          {Below && !collapsed && <BelowPlace failed={t('ui.sideNav.belowFailed')}><Below open={!!openGroups[group.id]} /></BelowPlace>}
                        </div>
                      )
                    })}
                  </div>
                </div>
              </div>
            </div>
          )
        })}
      </nav>

      {flyout && flyGroup && (
        <div
          ref={flyoutBox}
          id={FLYOUT_ID}
          role="group"
          aria-label={flyGroup.label}
          data-testid="sidebar-flyout"
          style={{ top: flyout.anchor }}
          onMouseEnter={keepOpen}
          onMouseLeave={leave}
          onKeyDown={onFlyoutKey}
          onBlur={onBlur}
          className="sidenav-flyout menu"
        >
          <div className="menu-label flex items-center gap-2">
            <span>{flyGroup.label}</span>
            {flyGroup.tag && <BetaTag label={flyGroup.tag} />}
          </div>
          {flyGroup.items.map((item) => {
            const Below = item.below
            return (
              <div key={item.href} className="space-y-0.5">
                <ItemLink item={item} className="px-3 py-2" onClick={close} />
                {Below && <BelowPlace failed={t('ui.sideNav.belowFailed')}><Below open /></BelowPlace>}
              </div>
            )
          })}
        </div>
      )}

      {footer}
    </div>
  )
}
