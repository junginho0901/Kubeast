import { useCallback, useMemo, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { BulkActionDialog } from '@/components/bulk/BulkActionDialog'
import { BulkBar, type BulkAction, type BulkButton } from '@/components/bulk/BulkBar'
import type { BulkColumn } from '@/components/bulk/BulkCheck'
import { bulkKey, isChosen, useBulkSelection, type BulkTarget } from '@/components/bulk/bulkSelection'
import { workloadActionsFor } from '@/components/resource-detail/workload-actions/workloadActions'
import { useCluster } from '@/contexts/ClusterContext'
import { useWritesRefusedIn } from '@/hooks/useCanCreate'
import { usePermission } from '@/hooks/usePermission'
import { BULK_MAX } from '@/utils/bulkRun'
import { bulkHelpers } from './bulkHelpers'

export type BulkKind = 'Pod' | 'Job' | 'Deployment' | 'StatefulSet' | 'DaemonSet'

const WORKLOAD_BULK: readonly BulkAction[] = ['restart', 'scale']
const LABEL: Record<BulkAction, string> = { delete: 'Delete', restart: 'Restart', scale: 'Scale' }

/** A row as a bulk target: its namespace, name and the creation time the list gave. */
export const workloadTarget = (row: { namespace: string; name: string; created_at?: string | null }): BulkTarget => ({ namespace: row.namespace, name: row.name, createdAt: row.created_at ?? undefined })

/** The scope of a list's choice: the text searched, the namespaces chosen and what else cuts the rows (the state). */
export const bulkScope = (search: string, namespaces: readonly string[], state: string | null = null, app = ''): string =>
  [search, [...namespaces].sort().join(','), state ?? '', ...(app ? [app] : [])].join('|')

/** A list that holds a live watch needs no read after a run: the watch brings what changed. */
export const noReread = () => {}

export interface BulkListConfig<R> {
  kind: BulkKind
  /** what the list shows besides the cluster (search, namespaces, state, ...): another one starts a new choice */
  scope: string
  /** every row the list holds, all pages, after its search and state */
  rows: readonly R[]
  /** `rows` is the whole list, so a chosen row missing from it is gone and is dropped (a Pods answer holds one block only) */
  complete: boolean
  /** the rows of the page on screen */
  pageRows: readonly R[]
  target: (row: R) => BulkTarget
  /** read the list again after a run */
  reread: () => void
}

export interface BulkList<R> {
  /** null when the person may do none of the actions: the table then has no check column */
  column: BulkColumn<R> | null
  bar: ReactNode
  dialog: ReactNode
  /** for the list's chat layer: what is chosen, as it is on screen */
  chat: { selected?: { count: number; names: string[] } }
  count: number
}

/**
 * The choice, the bar and the window of a bulk action for one list screen. What the window lists and sends is the choice and
 * nothing else: it leaves when the search, the namespaces, the state or the cluster change, when the row is gone from a
 * list read whole, or when the same name was made again.
 */
export function useBulkList<R>(cfg: BulkListConfig<R>): BulkList<R> {
  const { t } = useTranslation()
  const tr = useCallback((k: string, fb: string, o?: Record<string, unknown>) => t(k, { defaultValue: fb, ...o }), [t])
  const { has } = usePermission()
  const refusedIn = useWritesRefusedIn()
  const { currentCluster } = useCluster()
  const { kind, target } = cfg

  const rowTargets = useMemo(() => cfg.rows.map(target), [cfg.rows, target])
  const sel = useBulkSelection(`${currentCluster}|${cfg.scope}`, rowTargets, { complete: cfg.complete })

  const held = useMemo<readonly BulkAction[]>(() => {
    if (kind === 'Pod') return has('resource.pod.delete') ? ['delete'] : []
    if (kind === 'Job') return has('resource.job.delete') ? ['delete'] : []
    const mine = workloadActionsFor(kind, has)
    return WORKLOAD_BULK.filter((a) => (mine as readonly string[]).includes(a))
  }, [kind, has])
  // the buttons the kind has, shut for a person who lacks that one (a Restart key alone leaves Scale shut)
  const offered = useMemo<readonly BulkAction[]>(() => (kind === 'Pod' || kind === 'Job' ? ['delete'] : kind === 'DaemonSet' ? ['restart'] : WORKLOAD_BULK), [kind])
  const buttons: BulkButton[] = offered.map((action) => ({
    action,
    label: LABEL[action],
    allowed: held.includes(action),
    reason: held.includes(action) ? undefined : tr('bulk.noPermission', 'Your role does not allow this.'),
  }))

  // the window opens on what was chosen then; the list changing under it changes nothing it sends
  const [open, setOpen] = useState<{ action: BulkAction; targets: BulkTarget[] } | null>(null)

  const pageTargets = useMemo(() => cfg.pageRows.map(target), [cfg.pageRows, target])
  const refusedReason = useCallback((row: R) => (refusedIn(target(row).namespace) ? tr('bulk.refusedNamespace', 'Changes from the console are refused in this namespace.') : undefined), [refusedIn, target, tr])
  const selectable = useMemo(() => cfg.pageRows.filter((r) => !refusedIn(target(r).namespace)), [cfg.pageRows, refusedIn, target])

  const column = useMemo<BulkColumn<R> | null>(() => {
    if (held.length === 0) return null
    const selectableTargets = selectable.map(target)
    const all = selectableTargets.length > 0 && selectableTargets.every((x) => isChosen(sel.choice, x))
    const some = pageTargets.some((x) => isChosen(sel.choice, x))
    return {
      isChosen: (row) => isChosen(sel.choice, target(row)),
      toggle: (row) => sel.toggle(target(row)),
      shutReason: (row) => refusedReason(row) ?? (sel.full ? tr('bulk.max', 'Up to {{max}} at a time', { max: BULK_MAX }) : undefined),
      page: { all, some, disabled: selectableTargets.length === 0, toggle: () => sel.togglePage(selectableTargets) },
      label: (row) => tr('bulk.chooseRow', 'Choose {{name}}', { name: bulkKey(target(row)) }),
    }
  }, [held, selectable, pageTargets, sel, target, refusedReason, tr])

  // where the list read holds only a block of the answer, a chosen row outside it cannot be seen: say how many
  const offScreen = useMemo(() => {
    if (cfg.complete) return 0
    const held = new Set(rowTargets.map(bulkKey))
    return sel.targets.filter((x) => !held.has(bulkKey(x))).length
  }, [cfg.complete, rowTargets, sel.targets])

  const bar = column ? (
    <BulkBar
      offScreen={offScreen}
      count={sel.count}
      buttons={buttons}
      onAction={(action) => setOpen({ action, targets: sel.targets.slice() })}
      onClear={sel.clear}
    />
  ) : null

  const dialog = open ? (
    <BulkActionDialog
      helpers={bulkHelpers}
      action={open.action}
      kind={kind}
      targets={open.targets}
      onClose={(notDone) => {
        setOpen(null)
        if (notDone === null) return
        // what stays chosen is what was not done; the list is read again once
        sel.keepOnly(notDone)
        cfg.reread()
      }}
    />
  ) : null

  const chat = useMemo(() => (sel.count > 0 ? { selected: { count: sel.count, names: sel.targets.slice(0, 20).map(bulkKey) } } : {}), [sel.count, sel.targets])

  return { column, bar, dialog, chat, count: sel.count }
}
