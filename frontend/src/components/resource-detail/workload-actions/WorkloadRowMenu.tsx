import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { MoreHorizontal } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { menuHost, useMenuLayer } from '@/hooks/menuLayer'
import { WORKLOAD_ACTION_ICONS, useWorkloadActionLabel } from './workloadActionLabels'
import { rowMenuKey, scrollMovesButton, workloadActionsOf, type WorkloadAction } from './workloadActions'

// Room under a row's button for the menu; with less the menu opens upward.
const MENU_ROOM = 140

/** The menu's items, in the order the drawer shows them: the kind's, or those the holder may do (`actions`). */
export function WorkloadMenuItems({ kind, actions, onPick }: { kind: string; actions?: readonly WorkloadAction[]; onPick: (action: WorkloadAction) => void }) {
  const label = useWorkloadActionLabel()
  return (
    <>
      {(actions ?? workloadActionsOf(kind)).map((action) => {
        const Icon = WORKLOAD_ACTION_ICONS[action]
        return (
          <button
            key={action}
            type="button"
            role="menuitem"
            onClick={() => onPick(action)}
            className="w-full px-4 py-2 text-left text-sm text-slate-200 hover:bg-slate-600 focus-visible:bg-slate-600 focus-visible:outline-none flex items-center gap-2"
            data-testid={`workload-row-action-${action}`}
          >
            <Icon className="w-4 h-4" aria-hidden />
            {label(action)}
          </button>
        )
      })}
    </>
  )
}

/** The header cell of the lists' row menu column, its words for a screen reader only. The hidden label is a box of its own
 * (`sr-only` is absolutely positioned), placed against its nearest positioned ancestor: the cell is that ancestor, so the
 * label stays in the table's scroll box. Without it the label was placed against the page, and a table wider than its box
 * (DaemonSets at 1 070 px) made the page scroll sideways. */
export function WorkloadRowMenuHead() {
  const { t } = useTranslation()
  return <th className="relative py-3 px-4 w-[64px]"><span className="sr-only">{t('workloadActions.column', { defaultValue: 'Actions' })}</span></th>
}

// A list row's menu of a Deployment, StatefulSet or DaemonSet. The list decides whether a row has it (the app
// permission and the namespaces the server refuses writes in, which ask nothing per row); the window it opens reads the
// workload and says what the cluster and Argo CD's guard answer. Clicks and keys inside stay out of the row, which opens
// the drawer.
export function WorkloadRowMenu({ kind, name, actions, onPick }: { kind: string; name: string; actions?: readonly WorkloadAction[]; onPick: (action: WorkloadAction) => void }) {
  const { t } = useTranslation()
  const [at, setAt] = useState<{ right: number; top?: number; bottom?: number } | null>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const layer = useMenuLayer()

  useEffect(() => {
    if (!at) return
    menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus()
    const close = () => setAt(null)
    const onScroll = (e: Event) => {
      if (scrollMovesButton(e.target, buttonRef.current)) setAt(null)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      setAt(null)
      buttonRef.current?.focus()
    }
    window.addEventListener('resize', close)
    window.addEventListener('scroll', onScroll, true)
    document.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('resize', close)
      window.removeEventListener('scroll', onScroll, true)
      document.removeEventListener('keydown', onKey)
    }
  }, [at])

  if ((actions ?? workloadActionsOf(kind)).length === 0) return null

  const toggle = () => {
    if (at) return setAt(null)
    const r = buttonRef.current?.getBoundingClientRect()
    if (!r) return
    const right = window.innerWidth - r.right
    setAt(window.innerHeight - r.bottom < MENU_ROOM ? { right, bottom: window.innerHeight - r.top + 4 } : { right, top: r.bottom + 4 })
  }
  const moveFocus = (e: ReactKeyboardEvent) => {
    const items = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])
    const i = items.indexOf(document.activeElement as HTMLButtonElement)
    const moves: Record<string, number> = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: items.length - 1 }
    const next = moves[e.key]
    if (e.key === 'Tab') setAt(null)
    if (next === undefined || items.length === 0) return
    e.preventDefault()
    items[(next + items.length) % items.length]?.focus()
  }

  return (
    <span
      className="inline-flex"
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => rowMenuKey(e, !!at, () => setAt(null), () => buttonRef.current?.focus())}
    >
      <button
        ref={buttonRef}
        type="button"
        className="btn-row px-1.5"
        aria-haspopup="menu"
        aria-expanded={!!at}
        aria-label={t('workloadActions.menu', { name, defaultValue: 'Actions for {{name}}' })}
        onClick={toggle}
        data-testid="workload-row-menu"
      >
        <MoreHorizontal className="w-4 h-4" aria-hidden />
      </button>
      {at && createPortal(
        <>
          {/* one layer for both: the menu comes after its backdrop */}
          <div className="fixed inset-0" style={{ zIndex: layer }} onClick={() => setAt(null)} />
          <div
            ref={menuRef}
            role="menu"
            aria-label={t('workloadActions.menu', { name, defaultValue: 'Actions for {{name}}' })}
            className="fixed bg-slate-700 border border-slate-600 rounded-lg shadow-lg py-1 min-w-[160px]"
            style={{ zIndex: layer, right: at.right, top: at.top, bottom: at.bottom }}
            onKeyDown={moveFocus}
          >
            {/* the window opens from the row's button, so its close gives the focus back there */}
            <WorkloadMenuItems kind={kind} actions={actions} onPick={(action) => { buttonRef.current?.focus(); setAt(null); onPick(action) }} />
          </div>
        </>,
        menuHost(buttonRef.current),
      )}
    </span>
  )
}
