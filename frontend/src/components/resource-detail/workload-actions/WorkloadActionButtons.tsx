import { useWorkloadActions } from './useWorkloadActions'
import { WORKLOAD_ACTION_ICONS, useWorkloadActionLabel } from './workloadActionLabels'
import { workloadActionsOf } from './workloadActions'

// The drawer header's buttons of a Deployment, StatefulSet or DaemonSet. The drawer shows them where it would show its
// YAML editor's Apply: the person may edit the object (app permission and the cluster's answer) and Argo CD's guard
// does not refuse it.
export function WorkloadActionButtons({ kind, namespace, name }: { kind: string; namespace: string; name: string }) {
  const label = useWorkloadActionLabel()
  const { open, element } = useWorkloadActions()
  const actions = workloadActionsOf(kind)
  if (actions.length === 0) return null
  return (
    <>
      {actions.map((action) => {
        const Icon = WORKLOAD_ACTION_ICONS[action]
        return (
          <button key={action} type="button" className="btn-row" onClick={() => open(action, { kind, namespace, name })} data-testid={`workload-action-${action}`}>
            <Icon className="w-3.5 h-3.5" aria-hidden />
            {label(action)}
          </button>
        )
      })}
      {element}
    </>
  )
}
