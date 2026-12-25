import { lazy, Suspense, useContext, useEffect, useLayoutEffect, useRef, useState, type ComponentType, type KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import ClusterMark from '@/components/ClusterMark'
import { newKeep } from '@/components/logs/logKeep'
import ScreenBoundary from '@/components/ScreenBoundary'
import { ActionButton } from '@/components/ui/ActionButton'
import { IconButton } from '@/components/ui/IconButton'
import { Minus, X } from '@/components/ui/icons'
import PanelFrame from '@/components/ui/PanelFrame'
import { useCluster } from '@/contexts/ClusterContext'
import { useClusterList } from '@/hooks/useAccessibleClusterSelection'
import { modalOpen } from '@/hooks/useModalStack'
import { ConfirmContext } from '@/services/confirm'
import { DockStoreContext, type DockStore } from './DockContext'
import { isShown, windowTitle, type DockWindow } from './dockModel'

const DockBody = lazy(() => import('./DockBody'))

const TASKBAR = '2.5rem'
const PANEL = 'min(320px, 75vh)'

/** Draws the Dock and its Taskbar. Outside the box the layout remounts for another cluster: the shells stay open. */
// `detail`: what a detail window draws, given by the layout: shared code loads no module
export function DockHost({ kiosk, detail }: { kiosk: boolean; detail?: ComponentType }) {
  const store = useContext(DockStoreContext)
  if (!store || store.state.windows.length === 0) return null
  return <Dock store={store} kiosk={kiosk} detail={detail} />
}

function Dock({ store, kiosk, detail }: { store: DockStore; kiosk: boolean; detail?: ComponentType }) {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, opts?: Record<string, unknown>) => t(`dock.${key}`, { defaultValue: fallback, ...opts })
  const { state } = store
  const { currentCluster, setCurrentCluster } = useCluster()
  const { data: clusters } = useClusterList()
  const confirm = useContext(ConfirmContext)
  const barRef = useRef<HTMLDivElement>(null)
  // the question under way: closed as Cancel once its window is gone
  const asking = useRef<{ instance: number; controller: AbortController } | null>(null)
  const shown = kiosk ? undefined : state.windows.find((w) => isShown(state, w, currentCluster))
  const height = kiosk ? null : shown ? `calc(${TASKBAR} + ${PANEL})` : TASKBAR

  useEffect(() => {
    const q = asking.current
    if (q && !state.windows.some((w) => w.instance === q.instance)) q.controller.abort()
  }, [state.windows])
  useEffect(() => () => asking.current?.controller.abort(), [])

  // what the page and the floating chat keep clear of (index.css, .dock-room)
  useLayoutEffect(() => {
    if (!height) return
    const style = document.documentElement.style
    style.setProperty('--app-dock-h', height)
    return () => { style.removeProperty('--app-dock-h') }
  }, [height])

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
    const page = document.querySelector<HTMLElement>('main')
    // as long as it has the focus, as the drawer lands on a list (resource-detail/drawerFocus)
    page?.setAttribute('tabindex', '-1')
    page?.addEventListener('blur', () => page.removeAttribute('tabindex'), { once: true })
    page?.focus({ preventScroll: true })
  }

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
      if (shown === w) {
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
    <div data-testid="dock" data-dock="" className={kiosk ? 'hidden' : 'fixed bottom-0 right-0 left-[var(--app-sidebar-w,0px)] z-1100'}>
      <PanelFrame place="dock" data-testid="dock-panel" hidden={!shown} className="h-[min(320px,75vh)]">
        {state.windows.map((w) => (
          <Window key={w.instance} store={store} w={w} shown={shown === w} clusterName={nameOf(w.cluster)} mark={clusters?.find((c) => c.id === w.cluster)?.display_mark} detail={detail} onMinimize={() => minimize(w.instance)} onClose={() => close(w.instance)} onCloseAsked={() => { void closeAsked(w.instance) }} />
        ))}
      </PanelFrame>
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
                data-on={shown === w}
                aria-expanded={shown === w}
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
  clusterName: string
  mark: Parameters<typeof ClusterMark>[0]['mark']
  detail?: ComponentType
  onMinimize: () => void
  onClose: () => void
  onCloseAsked: () => void
}

function Window({ store, w, shown, clusterName, mark, detail, onMinimize, onClose, onCloseAsked }: WindowProps) {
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
      else (ref.current?.querySelector<HTMLElement>('.xterm-helper-textarea') ?? ref.current)?.focus()
    }, 0)
    return () => clearTimeout(timer)
    // once per asking
  }, [store.opened]) // eslint-disable-line react-hooks/exhaustive-deps

  const minimize = t('dock.minimize', { defaultValue: 'Minimize' })
  const actions = (
    <>
      <span className="max-w-[12rem] truncate text-xs text-fg-neutral-muted">{clusterName}</span>
      <ClusterMark mark={mark} />
      <IconButton className="shrink-0" hitArea icon={<Minus className="h-4 w-4" />} aria-label={minimize} title={minimize} onClick={onMinimize} />
    </>
  )

  return (
    <section ref={ref} data-dock-window={w.instance} role="complementary" aria-label={t('dock.windowName', { defaultValue: 'Dock: {{title}}', title })} tabIndex={-1} hidden={!shown} className="h-full min-h-0">
      {/* no Retry for a debug window: drawing it again adds another debug container, which cannot be removed */}
      <ScreenBoundary place="dock" at={String(w.instance)} noRetry={w.kind === 'terminal' && w.spec.mode === 'debug'} onFail={() => store.setStatus(w.instance, 'ended')} onClose={onCloseAsked}>
        <Suspense fallback={null}>
          {/* a terminal stays drawn while hidden, its socket with it; a log view or a detail goes, and its reads */}
          {(w.kind === 'terminal' || shown) && (
            <DockBody window={w} shown={shown} actions={actions} keep={keep} store={store} detail={detail} onStatus={(status) => store.setStatus(w.instance, status)} onClose={onClose} />
          )}
        </Suspense>
      </ScreenBoundary>
    </section>
  )
}
