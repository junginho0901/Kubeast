import { useState, type ReactNode } from 'react'
import { useWritesRefusedIn } from '@/hooks/useCanCreate'
import { usePermission } from '@/hooks/usePermission'
import { WorkloadActionDialog, type WorkloadActionTarget } from './WorkloadActionDialog'
import { workloadActionsFor, type WorkloadAction } from './workloadActions'
import { SnackbarNotice } from '@/components/ui/SnackbarNotice'

// One confirm window and the line that says what the server took, for the buttons of a drawer or of a list's rows.
export function useWorkloadActions(): { open: (action: WorkloadAction, target: WorkloadActionTarget) => void; element: ReactNode } {
  const [opened, setOpened] = useState<{ action: WorkloadAction; target: WorkloadActionTarget } | null>(null)
  const [done, setDone] = useState<string | null>(null)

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
      {done && <SnackbarNotice message={done} tone="positive" testId="workload-action-done" onShown={() => setDone(null)} />}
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
