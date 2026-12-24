import { useId } from 'react'
import { useTranslation } from 'react-i18next'
import { ActionFailure } from '@/components/ActionFailure'
import CustomDropdown from '@/components/CustomDropdown'
import { failureText } from '@/utils/failureText'
import { IMAGE_MAX_LENGTH, MAX_REPLICAS, imageProblem, isPaused, parseReplicas, specReplicas, templateContainers, type WorkloadAction } from './workloadActions'

const inputClass = 'h-10 w-full rounded-lg border border-control bg-slate-900/60 px-3 text-sm font-mono text-ink focus:border-primary-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-400 disabled:opacity-50'

export interface WorkloadActionBodyProps {
  action: WorkloadAction
  kind: string
  namespace: string
  name: string
  // the workload as just read; undefined while it is read
  object: Record<string, unknown> | undefined
  readError: unknown
  // the Argo CD Application that manages it, and whether the guard refuses writes to it
  argoApp: string | null
  blocked: boolean
  // the HPA that scales the workload, which may set a scale back
  hpaName?: string | null
  replicas: string
  onReplicas: (text: string) => void
  container: string
  onContainer: (name: string) => void
  image: string
  onImage: (text: string) => void
  busy: boolean
  error: unknown
}

// What the confirm window of a button says: what changes, the Argo CD Application that manages the workload, and the
// field the change takes. It is drawn without the window frame so a test can read it.
export function WorkloadActionBody(p: WorkloadActionBodyProps) {
  const { t } = useTranslation()
  const tr = (k: string, fb: string, o?: Record<string, unknown>) => t(k, { defaultValue: fb, ...o })
  const replicasId = useId()
  const containerId = useId()
  const imageId = useId()
  const hintId = useId()
  const target = { kind: p.kind, namespace: p.namespace, name: p.name }

  const what = {
    restart: tr('workloadActions.restart.what', 'Every pod of {{kind}} {{namespace}}/{{name}} is replaced, as its update strategy rolls them: the pod template gets kubectl.kubernetes.io/restartedAt with the time now, as kubectl rollout restart sets it.', target),
    scale: tr('workloadActions.scale.what', 'Sets how many pods {{kind}} {{namespace}}/{{name}} asks for. Pods are added or removed to match.', target),
    image: tr('workloadActions.image.what', 'Changes one container image in the pod template of {{kind}} {{namespace}}/{{name}}. Its pods are replaced, as its update strategy rolls them.', target),
  }[p.action]

  const containers = templateContainers(p.object)
  const current = containers.find((c) => c.name === p.container)
  const currentReplicas = specReplicas(p.object)
  const replicasOk = parseReplicas(p.replicas) !== null
  const problem = p.action === 'image' ? imageProblem(p.image) : null

  return (
    <div className="space-y-3" data-testid="workload-action-body" data-action={p.action}>
      <p className="text-sm text-slate-300 [overflow-wrap:anywhere]">{what}</p>

      {p.argoApp && (p.blocked ? (
        <p className="text-sm text-amber-300 px-3 py-2 bg-amber-500/10 border border-amber-500/30 rounded-lg [overflow-wrap:anywhere]" data-testid="workload-action-argo-blocked">
          {tr('common.gitops.blocked', 'Managed by Argo CD — change it in Git. Writes from the console are refused.')}
        </p>
      ) : (
        <p className="text-sm text-amber-300 px-3 py-2 bg-amber-500/10 border border-amber-500/30 rounded-lg [overflow-wrap:anywhere]" data-testid="workload-action-argo-warn">
          {tr('common.gitops.confirm', 'Argo CD application "{{app}}" manages this object; a change made here is reverted on the next sync. Change it in Git instead. Continue anyway?', { app: p.argoApp })}
        </p>
      ))}

      {p.readError ? (
        <p role="alert" className="text-sm text-notice-text-failed break-words" data-testid="workload-action-read-failed">
          {tr('workloadActions.readFailed', 'Could not read the {{kind}}: {{reason}}', { kind: p.kind, reason: failureText(p.readError) })}
        </p>
      ) : !p.object ? (
        <p className="text-sm text-slate-400">{tr('common.loading', 'Loading...')}</p>
      ) : p.action === 'restart' ? (
        isPaused(p.object) && (
          <p className="text-sm text-amber-300" data-testid="workload-action-paused">
            {tr('workloadActions.restart.paused', 'This Deployment is paused, so it cannot be restarted. Resume its rollout first.')}
          </p>
        )
      ) : p.action === 'scale' ? (
        <div className="space-y-1">
          {p.hpaName && (
            <p className="mb-2 text-sm text-amber-300 px-3 py-2 bg-amber-500/10 border border-amber-500/30 rounded-lg [overflow-wrap:anywhere]" data-testid="workload-action-hpa">
              {tr('workloadActions.scale.hpa', 'HPA {{hpa}} scales this {{kind}} and may soon set its replicas back.', { hpa: p.hpaName, kind: p.kind })}
            </p>
          )}
          <p className="text-xs text-slate-400" data-testid="workload-action-replicas-now">
            {tr('workloadActions.scale.now', 'Replicas now: {{replicas}}', { replicas: currentReplicas ?? '-' })}
          </p>
          <label htmlFor={replicasId} className="block text-xs font-semibold text-slate-400">{tr('workloadActions.scale.field', 'Replicas')}</label>
          <input
            id={replicasId}
            className={inputClass}
            inputMode="numeric"
            value={p.replicas}
            onChange={(e) => p.onReplicas(e.target.value)}
            disabled={p.busy}
            aria-invalid={!replicasOk}
            aria-describedby={replicasOk ? undefined : hintId}
            data-testid="workload-action-replicas"
          />
          {!replicasOk && (
            <p id={hintId} className="text-xs text-notice-text-failed">
              {tr('workloadActions.scale.invalid', 'Enter a whole number from 0 to {{max}}.', { max: MAX_REPLICAS })}
            </p>
          )}
        </div>
      ) : (
        <div className="space-y-2">
          <div>
            <label htmlFor={containerId} className="block text-xs font-semibold text-slate-400 mb-1">{tr('workloadActions.image.container', 'Container')}</label>
            <CustomDropdown
              id={containerId}
              placement="auto"
              wrap
              testId="workload-action-container"
              ariaLabel={tr('workloadActions.image.container', 'Container')}
              value={p.container}
              onChange={p.onContainer}
              disabled={p.busy}
              options={containers.map((c) => ({ value: c.name, label: c.init ? tr('workloadActions.image.initContainer', '{{name}} (init container)', { name: c.name }) : c.name }))}
            />
          </div>
          <p className="text-xs text-slate-400 [overflow-wrap:anywhere]" data-testid="workload-action-image-now">
            {tr('workloadActions.image.now', 'Image now: {{image}}', { image: current?.image || '-' })}
          </p>
          <div>
            <label htmlFor={imageId} className="block text-xs font-semibold text-slate-400 mb-1">{tr('workloadActions.image.field', 'New image')}</label>
            <input
              id={imageId}
              className={inputClass}
              value={p.image}
              onChange={(e) => p.onImage(e.target.value)}
              disabled={p.busy}
              spellCheck={false}
              autoComplete="off"
              aria-invalid={problem !== null}
              aria-describedby={problem || (current && p.image === current.image) ? hintId : undefined}
              data-testid="workload-action-image"
            />
            {problem ? (
              <p id={hintId} className="mt-1 text-xs text-notice-text-failed">
                {{
                  empty: tr('workloadActions.image.empty', 'Enter an image.'),
                  spaces: tr('workloadActions.image.spaces', 'An image has no spaces.'),
                  long: tr('workloadActions.image.long', 'An image is at most {{max}} characters.', { max: IMAGE_MAX_LENGTH }),
                }[problem]}
              </p>
            ) : current && p.image === current.image ? (
              <p id={hintId} className="mt-1 text-xs text-slate-400">{tr('workloadActions.image.same', 'The container has this image now.')}</p>
            ) : null}
          </div>
        </div>
      )}

      <ActionFailure error={p.error} action="change" testId="workload-action-error" />
    </div>
  )
}
