import { useWorkloadActions } from './useWorkloadActions'
import { WORKLOAD_ACTION_ICONS, useWorkloadActionLabel } from './workloadActionLabels'
import { workloadActionsOf, type WorkloadAction } from './workloadActions'
import { ActionButton } from '@/components/ui/ActionButton'

// The drawer header's buttons of a Deployment, StatefulSet or DaemonSet. The drawer shows them where it would show its
// YAML editor's Apply: the person may edit the object (app permission and the cluster's answer) and Argo CD's guard
// does not refuse it; with the Restart key and not the edit permission, Restart alone (`actions`).
export function WorkloadActionButtons({ kind, namespace, name, actions: shown }: { kind: string; namespace: string; name: string; actions?: readonly WorkloadAction[] }) {
  const label = useWorkloadActionLabel()
  const { open, element } = useWorkloadActions()
  const actions = shown ?? workloadActionsOf(kind)
  if (actions.length === 0) return null
  return (
    <>
      {actions.map((action) => {
        const Icon = WORKLOAD_ACTION_ICONS[action]
        return (
          <ActionButton key={action} size="xsmall" onClick={() => open(action, { kind, namespace, name })} data-testid={`workload-action-${action}`}>
            <Icon className="w-3.5 h-3.5" aria-hidden />
            {label(action)}
          </ActionButton>
        )
      })}
      {element}
    </>
  )
}
