import { useId } from 'react'
import { useTranslation } from 'react-i18next'
import { ActionFailure } from '@/components/ActionFailure'
import { Callout } from '@/components/ui/Callout'
import { Field } from '@/components/ui/Field'
import { QuantityPicker } from '@/components/ui/QuantityPicker'
import Select from '@/components/ui/Select'
import { TextField } from '@/components/ui/TextField'
import { failureText } from '@/utils/failureText'
import { IMAGE_MAX_LENGTH, MAX_REPLICAS, imageProblem, isPaused, parseReplicas, specReplicas, templateContainers, type WorkloadAction } from './workloadActions'
import { LoadingSection } from '@/components/ui/LoadingSection'

export interface WorkloadActionBodyProps {
  action: WorkloadAction
  // the id of the words that say what changes
  questionId?: string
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
  // the HPAs could not be read: said as the window of several says it, not left as "none"
  hpaUnread?: boolean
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
  const containerId = useId()
  const target = { kind: p.kind, namespace: p.namespace, name: p.name }

  const what = {
    restart: tr('workloadActions.restart.what', 'Every pod of {{kind}} {{namespace}}/{{name}} is replaced, as its update strategy rolls them. The pod template gets kubectl.kubernetes.io/restartedAt with the time now, as kubectl rollout restart sets it.', target),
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
      <p id={p.questionId} className={`text-sm [overflow-wrap:anywhere] ${p.action === 'restart' ? 'text-fg-neutral' : 'text-fg-neutral-muted'}`}>{what}</p>

      {p.argoApp && (p.blocked ? (
        <Callout tone="warning" data-testid="workload-action-argo-blocked">
          {tr('common.gitops.blocked', 'Managed by Argo CD. Change it in Git. Writes from the console are refused.')}
        </Callout>
      ) : (
        <Callout tone="warning" data-testid="workload-action-argo-warn">
          {tr('common.gitops.confirm', 'Argo CD application "{{app}}" manages this object; a change made here is reverted on the next sync. Change it in Git instead. Continue anyway?', { app: p.argoApp })}
        </Callout>
      ))}

      {p.readError ? (
        <p role="alert" className="text-sm text-fg-critical break-words" data-testid="workload-action-read-failed">
          {tr('workloadActions.readFailed', 'Could not read the {{kind}}: {{reason}}', { kind: p.kind, reason: failureText(p.readError) })}
        </p>
      ) : !p.object ? (
        <LoadingSection size={24} />
      ) : p.action === 'restart' ? (
        isPaused(p.object) && (
          <p className="text-sm text-fg-warning-contrast" data-testid="workload-action-paused">
            {tr('workloadActions.restart.paused', 'This Deployment is paused, so it cannot be restarted. Resume its rollout first.')}
          </p>
        )
      ) : p.action === 'scale' ? (
        <div className="space-y-1">
          {p.hpaName && (
            <Callout tone="warning" className="mb-2" data-testid="workload-action-hpa">
              {tr('workloadActions.scale.hpa', 'HPA {{hpa}} scales this {{kind}} and may soon set its replicas back.', { hpa: p.hpaName, kind: p.kind })}
            </Callout>
          )}
          {p.hpaUnread && (
            <Callout tone="warning" className="mb-2" data-testid="workload-action-hpa-unread">
              {tr('bulk.hpaUnknown', 'Could not read the HPAs: an autoscaler may set these back.')}
            </Callout>
          )}
          <p className="text-xs text-fg-neutral-muted" data-testid="workload-action-replicas-now">
            {tr('workloadActions.scale.now', 'Replicas now: {{replicas}}', { replicas: currentReplicas ?? '-' })}
          </p>
          <Field
            label={tr('workloadActions.scale.field', 'Replicas')}
            problem={replicasOk ? undefined : tr('workloadActions.scale.invalid', 'Enter a whole number from 0 to {{max}}.', { max: MAX_REPLICAS })}
          >
            {(ids) => (
              <QuantityPicker
                {...ids}
                value={p.replicas}
                onChange={p.onReplicas}
                max={MAX_REPLICAS}
                disabled={p.busy}
                data-testid="workload-action-replicas"
              />
            )}
          </Field>
        </div>
      ) : (
        <div className="space-y-2">
          <div>
            <label htmlFor={containerId} className="block text-xs font-semibold text-fg-neutral-muted mb-1">{tr('workloadActions.image.container', 'Container')}</label>
            <Select
              id={containerId}
              size="small"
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
          <p className="text-xs text-fg-neutral-muted [overflow-wrap:anywhere]" data-testid="workload-action-image-now">
            {tr('workloadActions.image.now', 'Image now: {{image}}', { image: current?.image || '-' })}
          </p>
          <Field
            label={tr('workloadActions.image.field', 'New image')}
            problem={problem ? {
              empty: tr('workloadActions.image.empty', 'Enter an image.'),
              spaces: tr('workloadActions.image.spaces', 'An image has no spaces.'),
              long: tr('workloadActions.image.long', 'An image is at most {{max}} characters.', { max: IMAGE_MAX_LENGTH }),
            }[problem] : undefined}
            hint={current && p.image === current.image ? tr('workloadActions.image.same', 'The container has this image now.') : undefined}
          >
            {(ids) => (
              <TextField
                {...ids}
                mono
                value={p.image}
                onChange={(e) => p.onImage(e.target.value)}
                disabled={p.busy}
                spellCheck={false}
                autoComplete="off"
                data-testid="workload-action-image"
              />
            )}
          </Field>
        </div>
      )}

      <ActionFailure error={p.error} action="change" testId="workload-action-error" />
    </div>
  )
}
