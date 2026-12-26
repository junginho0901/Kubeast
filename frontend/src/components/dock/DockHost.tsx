import { lazy, Suspense, useContext, useEffect, useLayoutEffect, useRef, useState, type ComponentType, type KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import ClusterMark from '@/components/ClusterMark'
import { newKeep } from '@/components/logs/logKeep'
import ScreenBoundary from '@/components/ScreenBoundary'
import { ActionButton } from '@/components/ui/ActionButton'
import { IconButton } from '@/components/ui/IconButton'
import { Columns2, Maximize2, Minus, X } from '@/components/ui/icons'
import PanelFrame from '@/components/ui/PanelFrame'
import { useCluster } from '@/contexts/ClusterContext'
import { useClusterList } from '@/hooks/useAccessibleClusterSelection'
import { modalOpen } from '@/hooks/useModalStack'
import { ConfirmContext } from '@/services/confirm'
import { menuWindowOpen, SIDEBAR_ID, useNarrowScreen } from '@/utils/narrowSidebar'
import { DockStoreContext, type DockStore } from './DockContext'
import * as layout from './dockLayout'
import { placed, windowTitle, type DockWindow, type Placed } from './dockModel'
import { isDockCycleKey, nextRegion, type DockRegion } from './dockShortcut'
import ResizeHandle from './ResizeHandle'
import { watchSize } from './terminalView'

const DockBody = lazy(() => import('./DockBody'))

const TASKBAR = '2.5rem'

// the screen, and what stands left of the page (the sidebar)
function useScreen(kiosk: boolean) {
  const [screen, setScreen] = useState({ width: 0, height: 0, left: 0 })
  useLayoutEffect(() => {
    // the box around main: it starts where the sidebar ends, whatever covers the page
    const page = document.querySelector?.<HTMLElement>('.dock-room') ?? null
    const measure = () => setScreen((was) => {
      const now = { width: window.innerWidth || 0, height: window.innerHeight || 0, left: Math.round(page?.getBoundingClientRect?.().left ?? 0) }
      return now.width === was.width && now.height === was.height && now.left === was.left ? was : now
    })
    measure()
    window.addEventListener('resize', measure)
    const unwatch = watchSize(page, measure)
    return () => {
      window.removeEventListener('resize', measure)
      unwatch()
    }
  }, [kiosk])
  return screen
}

// a length the page keeps clear of (index.css, .dock-room), gone with what takes it
function useRootLength(name: string, value: string | null) {
  useLayoutEffect(() => {
    if (!value) return
    const style = document.documentElement.style
    style.setProperty(name, value)
    return () => { style.removeProperty(name) }
  }, [name, value])
}

const inWindow = (el: Element | null): HTMLElement | null => el?.closest?.<HTMLElement>('[data-dock-window]') ?? null

// what a maximized window covers; on a narrow screen the sidebar is the menu window, opened over the page
const coveredBoxes = (narrow: boolean) => [document.querySelector<HTMLElement>('.dock-room'), narrow ? null : document.getElementById?.(SIDEBAR_ID)]

// the main landmark takes the focus as long as it has it, as the drawer lands on a list (resource-detail/drawerFocus)
function focusPage() {
  const page = document.querySelector<HTMLElement>('main')
  page?.setAttribute('tabindex', '-1')
  page?.addEventListener('blur', () => page.removeAttribute('tabindex'), { once: true })
  page?.focus({ preventScroll: true })
}

const intoWindow = (section: HTMLElement | null) => (section?.querySelector<HTMLElement>('.xterm-helper-textarea') ?? section)?.focus()

/** Draws the Dock and its Taskbar. Outside the box the layout remounts for another cluster: the shells stay open. */
// `detail`: what a detail window draws, given by the layout: shared code loads no module. `path`: the page's address.
export function DockHost({ kiosk, detail, path }: { kiosk: boolean; detail?: ComponentType; path?: string }) {
  const store = useContext(DockStoreContext)
  if (!store || store.state.windows.length === 0) return null
  return <Dock store={store} kiosk={kiosk} detail={detail} path={path} />
}

function Dock({ store, kiosk, detail, path }: { store: DockStore; kiosk: boolean; detail?: ComponentType; path?: string }) {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, opts?: Record<string, unknown>) => t(`dock.${key}`, { defaultValue: fallback, ...opts })
  const { state } = store
  const { currentCluster, setCurrentCluster } = useCluster()
  const { data: clusters } = useClusterList()
  const confirm = useContext(ConfirmContext)
  const barRef = useRef<HTMLDivElement>(null)
  // the question under way: closed as Cancel once its window is gone
  const asking = useRef<{ instance: number; controller: AbortController } | null>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const screen = useScreen(kiosk)
  const [sizes, setSizes] = useState(layout.readDockSizes)
  const height = layout.dockHeight(sizes.dockHeight, screen.height)
  const splitMax = layout.splitMax(screen.width, screen.left)
  const splitSize = layout.splitWidth(sizes.splitWidth, splitMax)
  const room = splitSize !== null
  const drawn: Placed = kiosk ? {} : placed(state, currentCluster, room)
  const max = drawn.maximized
  // the page keeps the room of what stands under a maximized window: maximizing sizes nothing behind it
  const under: Placed = max ? placed({ ...state, maximized: undefined }, currentCluster, room) : drawn
  const splitDrawn = under.split && splitSize !== null ? splitSize : 0
  const isDrawn = (w: DockWindow) => w === drawn.dock || w === drawn.split || w === max

  useEffect(() => {
    const q = asking.current
    if (q && !state.windows.some((w) => w.instance === q.instance)) q.controller.abort()
  }, [state.windows])
  useEffect(() => () => asking.current?.controller.abort(), [])

  // what the page and the floating chat keep clear of
  useRootLength('--app-dock-h', kiosk ? null : under.dock ? `calc(${TASKBAR} + ${height}px)` : TASKBAR)
  useRootLength('--app-split-w', splitDrawn ? `${splitDrawn}px` : null)
  // the Dock's own boxes read these; a drag writes them without a render
  const draw = (name: string, size: number) => wrapRef.current?.style.setProperty?.(name, `${size}px`)
  useLayoutEffect(() => {
    draw('--dock-h', height)
    draw('--dock-split', splitDrawn)
    // and the window: a line that goes mid-drag leaves the size it was drawing
  }, [height, splitDrawn, drawn.dock?.instance])
  const keep = (next: Partial<layout.DockSizes>) => {
    const all = { ...sizes, ...next }
    setSizes(all)
    layout.saveDockSizes(all)
  }

  // the page and the sidebar under a maximized window take no focus or press
  const covered = !!max
  const narrow = useNarrowScreen()
  useEffect(() => {
    if (!covered) return
    const boxes = coveredBoxes(narrow)
    for (const box of boxes) box?.setAttribute('inert', '')
    return () => { for (const box of boxes) box?.removeAttribute('inert') }
  }, [covered, narrow])
  // another page asked for (the menu, Back): it is shown, not changed behind a maximized window
  const pathWas = useRef(path)
  useEffect(() => {
    if (pathWas.current === path) return
    pathWas.current = path
    if (state.maximized !== undefined) store.maximize(state.maximized)
  }, [path]) // eslint-disable-line react-hooks/exhaustive-deps
  const nameOf = (id: string) => clusters?.find((c) => c.id === id)?.display_name ?? id

  // the Taskbar's buttons, in the windows' order
  const tabButtons = () => [...(barRef.current?.querySelectorAll<HTMLElement>('[data-dock-tab]') ?? [])]
  const tabOf = (instance: number) => tabButtons()[state.windows.findIndex((w) => w.instance === instance)]

  const minimize = (instance: number) => {
    tabOf(instance)?.focus()
    store.minimize(instance)
  }

  // closed by hand: the focus goes to the next window's button, else the one before, else to the page. What the console closes itself moves none.
  const close = (instance: number) => {
    const tabs = tabButtons()
    const at = state.windows.findIndex((w) => w.instance === instance)
    const next = tabs[at + 1] ?? tabs[at - 1]
    store.close(instance)
    if (next) {
      next.focus()
      return
    }
    // an inert page takes no focus, and the effect that lifts it has not run yet
    for (const box of coveredBoxes(narrow)) box?.removeAttribute('inert')
    focusPage()
  }

  // the window the focus was last in, or whose line it was on
  const held = useRef<number | null>(null)
  const noteFocus = (target: Element) => {
    const of = inWindow(target)?.getAttribute('data-dock-window') ?? target.getAttribute?.('data-dock-handle')
    held.current = of === null || of === undefined ? null : Number(of)
  }
  // a press anywhere else gives that up, though the page it lands on takes no focus
  useEffect(() => {
    const away = (e: Event) => { if (!wrapRef.current?.contains?.(e.target as Node)) held.current = null }
    window.addEventListener('pointerdown', away, true)
    return () => window.removeEventListener('pointerdown', away, true)
  }, [])
  // a narrower screen, a move or a maximize may take away what had the focus: it goes to that window, else to its
  // button. Another cluster and a window the console closes move none.
  const drawnKey = [drawn.dock?.instance, drawn.split?.instance, max?.instance, room].join()
  const clusterWas = useRef(currentCluster)
  useLayoutEffect(() => {
    const was = clusterWas.current
    clusterWas.current = currentCluster
    const instance = held.current
    const w = state.windows.find((x) => x.instance === instance)
    if (was !== currentCluster || !w) return
    const on = document.activeElement
    const gone = !on || on === document.body || !!inWindow(on)?.hasAttribute('hidden')
    if (!gone) return
    if (isDrawn(w)) wrapRef.current?.querySelector<HTMLElement>(`[data-dock-window="${w.instance}"]`)?.focus()
    else tabOf(w.instance)?.focus()
  }, [drawnKey, currentCluster]) // eslint-disable-line react-hooks/exhaustive-deps

  // Ctrl+backtick: the page, the Dock, the Split, the page
  const onPage = useRef<HTMLElement | null>(null)
  const cycle = (e: globalThis.KeyboardEvent) => {
    if (!isDockCycleKey(e) || kiosk || modalOpen() || menuWindowOpen()) return
    // heard before the shell
    e.preventDefault()
    e.stopPropagation()
    if (e.repeat) return
    const on = document.activeElement as HTMLElement | null
    const section = (w: DockWindow) => wrapRef.current?.querySelector<HTMLElement>(`[data-dock-window="${w.instance}"]`) ?? null
    const first = max ?? drawn.dock
    // the Dock is its window, or its Taskbar: where a window is maximized, the Taskbar is the other stop
    const bar = () => (tabOf(state.active ?? 0) ?? tabButtons()[0])?.focus()
    const inside = !!on && !!wrapRef.current?.contains?.(on)
    const inSection = inside ? inWindow(on) : null
    const split = drawn.split
    const from: DockRegion = !inside ? 'page'
      : max ? (inSection ? 'dock' : 'split')
        : split && (inSection?.getAttribute('data-dock-window') === String(split.instance) || on?.getAttribute?.('data-dock-handle') === String(split.instance)) ? 'split' : 'dock'
    if (from === 'page') onPage.current = on
    const to = nextRegion(from, !!split, !!max)
    if (to === 'dock') {
      if (first) intoWindow(section(first))
      else bar()
    } else if (to === 'split') {
      if (max) bar()
      else intoWindow(section(split!))
    } else if (onPage.current?.isConnected && onPage.current !== document.body) onPage.current.focus()
    else focusPage()
  }
  const cycleRef = useRef(cycle)
  cycleRef.current = cycle
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => cycleRef.current(e)
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  // closed from outside the window: what is edited in it goes only on a yes, as the drawer asks
  const closeAsked = async (instance: number) => {
    const w = state.windows.find((x) => x.instance === instance)
    if (!(w?.kind === 'detail' && w.dirty)) {
      close(instance)
      return
    }
    if (!confirm) return
    const controller = new AbortController()
    asking.current = { instance, controller }
    const yes = await confirm({
      title: t('common.yamlUnsavedTitle', { defaultValue: 'Unsaved YAML' }),
      message: t('common.yamlUnsaved', { defaultValue: 'You have unsaved YAML changes. Discard them?' }),
      confirmLabel: t('common.discard', { defaultValue: 'Discard' }),
      danger: true,
      signal: controller.signal,
    })
    if (yes) close(instance)
  }

  const press = async (w: DockWindow) => {
    if (w.cluster === currentCluster) {
      if (isDrawn(w)) {
        minimize(w.instance)
        return
      }
      tabOf(w.instance)?.focus()
      store.restore(w.instance)
      return
    }
    if (!confirm) return
    const controller = new AbortController()
    asking.current = { instance: w.instance, controller }
    const yes = await confirm({
      title: tr('switchTitle', 'Switch cluster?'),
      message: tr('switchBody', 'This window belongs to {{cluster}}. Switching changes the whole console.', { cluster: nameOf(w.cluster) }),
      confirmLabel: tr('switchConfirm', 'Switch'),
      signal: controller.signal,
    })
    if (!yes) return
    store.restore(w.instance)
    setCurrentCluster(w.cluster)
  }

  const moveAlong = (e: KeyboardEvent<HTMLDivElement>) => {
    const tabs = tabButtons()
    const at = tabs.indexOf(e.target as HTMLElement)
    if (at < 0) return
    if (e.key === 'Delete') {
      e.preventDefault()
      void closeAsked(state.windows[at].instance)
      return
    }
    const to = e.key === 'ArrowRight' ? at + 1 : e.key === 'ArrowLeft' ? at - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : null
    if (to === null) return
    e.preventDefault()
    tabs[(to + tabs.length) % tabs.length].focus()
  }

  return (
    <div
      ref={wrapRef}
      data-testid="dock"
      data-dock=""
      onFocus={(e) => noteFocus(e.target)}
      className={kiosk ? 'hidden' : `fixed bottom-0 z-1100 ${max ? 'inset-x-0' : 'left-[var(--app-sidebar-w,0px)] right-[var(--dock-split,0px)]'}`}
    >
      {drawn.dock && (
        <ResizeHandle axis="height" label={tr('resizeDock', 'Dock height')} of={drawn.dock.instance} value={height} min={Math.min(layout.DOCK_MIN, layout.dockMax(screen.height))} max={layout.dockMax(screen.height)} rest={layout.dockHeight(layout.DEFAULTS.dockHeight, screen.height)}
          onPreview={(size) => draw('--dock-h', size)} onCommit={(dockHeight) => keep({ dockHeight })} />
      )}
      {drawn.split && splitSize !== null && (
        <ResizeHandle axis="width" label={tr('resizeSplit', 'Split width')} of={drawn.split.instance} value={splitSize} min={layout.SPLIT_MIN} max={splitMax} rest={layout.splitWidth(layout.DEFAULTS.splitWidth, splitMax) ?? splitSize}
          onPreview={(size) => draw('--dock-split', size)} onCommit={(splitWidth) => keep({ splitWidth })} />
      )}
      {/* every window stays a child of this box wherever it is drawn: a move never mounts one anew */}
      <div data-testid="dock-panel" className={drawn.dock ? 'h-[var(--dock-h,20rem)]' : 'h-0'}>
        {state.windows.map((w) => (
          <Window key={w.instance} store={store} w={w} shown={isDrawn(w)} where={w === max ? 'maximized' : w === drawn.split ? 'split' : 'dock'} canSplit={room} clusterName={nameOf(w.cluster)} mark={clusters?.find((c) => c.id === w.cluster)?.display_mark} detail={detail} onMinimize={() => minimize(w.instance)} onClose={() => close(w.instance)} onCloseAsked={() => { void closeAsked(w.instance) }} />
        ))}
      </div>
      <PanelFrame place="dock" ref={barRef} role="toolbar" aria-label="Taskbar" onKeyDown={moveAlong} className="flex h-[2.5rem] items-center gap-3 overflow-x-auto px-3">
        {state.windows.map((w) => {
          const title = windowTitle(w)
          const away = w.cluster !== currentCluster
          return (
            <div key={w.instance} className="flex shrink-0 items-center gap-1">
              <ActionButton
                size="xsmall"
                data-dock-tab=""
                className={`max-w-[20rem] ${away ? 'text-fg-neutral-muted' : ''}`}
                data-on={isDrawn(w)}
                aria-expanded={isDrawn(w)}
                title={away ? tr('otherCluster', 'On cluster {{cluster}}', { cluster: nameOf(w.cluster) }) : title}
                onClick={() => { void press(w) }}
              >
                <span className="truncate">{title}</span>
                {away && <span className="truncate text-xs">{nameOf(w.cluster)}</span>}
                {w.kind === 'detail' && w.dirty && <span className="text-xs text-fg-neutral-muted">{tr('unsaved', 'Unsaved YAML')}</span>}
                {w.status === 'ended' && <span className="text-xs text-fg-neutral-muted">{tr('ended', 'Disconnected')}</span>}
              </ActionButton>
              <IconButton className="shrink-0" hitArea icon={<X className="h-3.5 w-3.5" />} aria-label={tr('close', 'Close {{title}}', { title })} onClick={() => { void closeAsked(w.instance) }} />
            </div>
          )
        })}
      </PanelFrame>
    </div>
  )
}

interface WindowProps {
  store: DockStore
  w: DockWindow
  shown: boolean
  where: 'dock' | 'split' | 'maximized'
  canSplit: boolean
  clusterName: string
  mark: Parameters<typeof ClusterMark>[0]['mark']
  detail?: ComponentType
  onMinimize: () => void
  onClose: () => void
  onCloseAsked: () => void
}

const PLACE_OF = {
  dock: 'h-full min-h-0',
  split: 'fixed bottom-0 right-0 top-[var(--app-bar-h,0px)] w-[var(--dock-split,30rem)]',
  maximized: 'fixed inset-x-0 bottom-[2.5rem] top-[var(--app-bar-h,0px)]',
} as const

function Window({ store, w, shown, where, canSplit, clusterName, mark, detail, onMinimize, onClose, onCloseAsked }: WindowProps) {
  const { t } = useTranslation()
  const ref = useRef<HTMLElement>(null)
  const title = windowTitle(w)
  // a log window's lines and settings live with the window, not with its body, which is drawn only while shown
  const [keep] = useState(() => (w.kind === 'logs' ? newKeep(w.settings) : null))

  // the press that asked for the window moves here once the drawer it came from has given the focus back: into its
  // terminal where there is one
  useEffect(() => {
    if (store.opened?.instance !== w.instance) return
    const timer = setTimeout(() => {
      if (modalOpen()) store.sayOpenedBehind()
      else intoWindow(ref.current)
    }, 0)
    return () => clearTimeout(timer)
    // once per asking
  }, [store.opened]) // eslint-disable-line react-hooks/exhaustive-deps

  const minimize = t('dock.minimize', { defaultValue: 'Minimize' })
  const toSplit = w.place === 'dock'
  const move = toSplit ? t('dock.moveToSplit', { defaultValue: 'Move to Split' }) : t('dock.moveToDock', { defaultValue: 'Move to Dock' })
  const maximize = where === 'maximized' ? t('dock.restore', { defaultValue: 'Restore size' }) : t('dock.maximize', { defaultValue: 'Maximize' })
  const actions = (
    <>
      <span className="max-w-[6rem] truncate text-xs text-fg-neutral-muted sm:max-w-[12rem]">{clusterName}</span>
      <ClusterMark mark={mark} />
      {/* off, not disabled, where the screen has no room: a button that had the focus keeps it */}
      <IconButton className="shrink-0 aria-disabled:opacity-40" hitArea icon={<Columns2 className="h-4 w-4" />} aria-label={move} title={toSplit && !canSplit ? t('dock.noRoom', { defaultValue: 'The screen is too narrow for the Split' }) : move} aria-disabled={toSplit && !canSplit ? true : undefined}
        onClick={() => { if (!toSplit || canSplit) store.move(w.instance, toSplit ? 'split' : 'dock') }} />
      <IconButton className="shrink-0" hitArea icon={<Maximize2 className="h-4 w-4" />} aria-label={maximize} title={maximize} onClick={() => store.maximize(w.instance)} />
      <IconButton className="shrink-0" hitArea icon={<Minus className="h-4 w-4" />} aria-label={minimize} title={minimize} onClick={onMinimize} />
    </>
  )

  return (
    <section ref={ref} data-dock-window={w.instance} data-dock-place={where} role="complementary" aria-label={where === 'split' ? t('dock.splitName', { defaultValue: 'Split: {{title}}', title }) : t('dock.windowName', { defaultValue: 'Dock: {{title}}', title })} tabIndex={-1} hidden={!shown} className={PLACE_OF[where]}>
      <PanelFrame place="dock" className={`h-full min-h-0 ${where === 'split' ? 'border-l' : ''}`}>
        {/* no Retry for a debug window: drawing it again adds another debug container, which cannot be removed */}
        <ScreenBoundary place="dock" at={String(w.instance)} noRetry={w.kind === 'terminal' && w.spec.mode === 'debug'} onFail={() => store.setStatus(w.instance, 'ended')} onClose={onCloseAsked}>
          <Suspense fallback={null}>
            {/* a terminal stays drawn while hidden, its socket with it; a log view or a detail goes, and its reads */}
            {(w.kind === 'terminal' || shown) && (
              <DockBody window={w} shown={shown} actions={actions} keep={keep} store={store} detail={detail} onStatus={(status) => store.setStatus(w.instance, status)} onClose={onClose} />
            )}
          </Suspense>
        </ScreenBoundary>
      </PanelFrame>
    </section>
  )
}
