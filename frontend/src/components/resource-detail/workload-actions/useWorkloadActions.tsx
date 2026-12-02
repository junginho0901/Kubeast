import { useEffect, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useWritesRefusedIn } from '@/hooks/useCanCreate'
import { usePermission } from '@/hooks/usePermission'
import { WorkloadActionDialog, type WorkloadActionTarget } from './WorkloadActionDialog'
import { workloadActionsFor, type WorkloadAction } from './workloadActions'

// One confirm window and the line that says what the server took, for the buttons of a drawer or of a list's rows.
export function useWorkloadActions(): { open: (action: WorkloadAction, target: WorkloadActionTarget) => void; element: ReactNode } {
  const { t } = useTranslation()
  const [opened, setOpened] = useState<{ action: WorkloadAction; target: WorkloadActionTarget } | null>(null)
  const [done, setDone] = useState<string | null>(null)
  useEffect(() => {
    if (!done) return
    const timer = setTimeout(() => setDone(null), 5000)
    return () => clearTimeout(timer)
  }, [done])

  const element = (
    <>
      {opened && (
        <WorkloadActionDialog
          {...opened.target}
          action={opened.action}
          onClose={() => setOpened(null)}
          onDone={(message) => { setOpened(null); setDone(message) }}
        />
      )}
      {done && (
        <div
          role="status"
          data-testid="workload-action-done"
          className="fixed bottom-4 right-4 z-50 max-w-md flex items-start gap-3 px-4 py-2 rounded-lg text-sm shadow-lg bg-emerald-700 text-white"
        >
          <span className="break-words">{done}</span>
          <button type="button" onClick={() => setDone(null)} aria-label={t('common.close', { defaultValue: 'Close' })} className="shrink-0 opacity-80 hover:opacity-100 hit-area-40">✕</button>
        </div>
      )}
    </>
  )
  return { open: (action, target) => setOpened({ action, target }), element }
}

// A list's row menus: the column shows for a holder of the kind's edit permission on this cluster, its menu every action,
// or of the Restart key, its menu Restart alone; a row's menu where the server takes writes in its namespace
// (`writeGuardedNamespaces`), as the list's create button reads it — nothing is asked per row. The window says what the
// cluster answers for that object.
export function useWorkloadRowActions(kind: string) {
  const { has } = usePermission()
  const refusedIn = useWritesRefusedIn()
  const { open, element } = useWorkloadActions()
  const actions = workloadActionsFor(kind, has)
  const column = actions.length > 0
  return {
    column,
    actions,
    rowHasMenu: (namespace: string) => column && !refusedIn(namespace),
    pick: (namespace: string, name: string) => (action: WorkloadAction) => open(action, { kind, namespace, name }),
    element,
  }
}
