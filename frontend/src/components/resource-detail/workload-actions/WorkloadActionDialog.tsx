import { useState, useId } from 'react'
import { useTranslation } from 'react-i18next'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '@/services/api'
import { ActionButton } from '@/components/ui/ActionButton'
import { Dialog } from '@/components/ui/Dialog'
import { useAIContext } from '@/hooks/useAIContext'
import { useClusterFeatures } from '@/hooks/usePrometheusQuery'
import { failureText } from '@/utils/failureText'
import { drawerResourceType } from '../crDetail'
import { detectArgoApp } from '../gitops'
import { useWindowWrite } from '../useWindowWrite'
import { WorkloadActionBody } from './WorkloadActionBody'
import { scalingHpa, specReplicas, templateContainers, workloadActionReady, type WorkloadAction } from './workloadActions'

export interface WorkloadActionTarget {
  kind: string
  namespace: string
  name: string
}

interface Props extends WorkloadActionTarget {
  action: WorkloadAction
  onClose: () => void
  // the sentence the screen shows once the server took the change
  onDone: (message: string) => void
}

const LABEL_EN: Record<WorkloadAction, string> = { restart: 'restart', scale: 'scale', image: 'set image' }

// The confirm window of a button. It reads the workload as it is now (the list's row may be old and lacks the
// annotations Argo CD's guard reads), says what changes and, for a workload an Argo CD Application manages, that the
// next sync reverts it — or, where the guard refuses writes, that the console cannot make it and sends nothing.
export function WorkloadActionDialog({ action, kind, namespace, name, onClose, onDone }: Props) {
  const { t } = useTranslation()
  const tr = (k: string, fb: string, o?: Record<string, unknown>) => t(k, { defaultValue: fb, ...o })
  const qc = useQueryClient()
  const send = useWindowWrite()
  const argoCfg = useClusterFeatures().data?.gitops?.argocd
  const { data: object, error: readError } = useQuery({
    queryKey: ['workload-action-object', kind, namespace, name],
    // apps' kinds by their group, as the drawer reads them: a CRD of another group may serve the same plural
    queryFn: () => api.getResourceJson(drawerResourceType(kind), name, namespace),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  })
  // a scale of a workload an HPA scales is set back by it: the window says so, and says when it could not read them
  const { data: hpas, error: hpasError } = useQuery({
    queryKey: ['workload-action-hpas', namespace],
    queryFn: () => api.getHPAs(namespace),
    enabled: action === 'scale',
    staleTime: 0,
    gcTime: 0,
    retry: false,
  })
  const hpaName = action === 'scale' ? scalingHpa(hpas, kind, name) : null
  const hpaUnread = action === 'scale' && !hpas && !!hpasError
  const argo = detectArgoApp(object, kind, argoCfg)
  const blocked = !!argo && argoCfg?.mode === 'block'

  // the fields start from what the workload has, until they are typed in
  const [replicasTyped, setReplicas] = useState<string | null>(null)
  const [containerPicked, setContainer] = useState<string | null>(null)
  const [imageTyped, setImage] = useState<string | null>(null)
  const questionId = useId()
  const containers = templateContainers(object)
  const container = containerPicked ?? containers.find((c) => !c.init)?.name ?? containers[0]?.name ?? ''
  const currentImage = containers.find((c) => c.name === container)?.image ?? ''
  const replicas = replicasTyped ?? (specReplicas(object) ?? '').toString()
  const image = imageTyped ?? currentImage

  const run = useMutation({
    mutationFn: () => send(async (cluster): Promise<string> => {
      const target = { kind, namespace, name }
      if (action === 'restart') {
        await api.restartWorkload(namespace, name, kind, cluster)
        return tr('workloadActions.restart.done', '{{kind}} {{name}} is restarting.', target)
      }
      if (action === 'scale') {
        const res = await api.scaleWorkload(namespace, name, kind, Number(replicas.trim()), cluster)
        return tr('workloadActions.scale.done', '{{kind}} {{name}}: replicas {{from}} → {{to}}.', { ...target, from: res.previous, to: res.replicas })
      }
      const res = await api.setWorkloadImage(namespace, name, kind, container, image, cluster)
      return res.unchanged
        ? tr('workloadActions.image.unchanged', '{{container}} has {{image}} already: nothing was sent.', { container: res.container, image: res.image })
        : tr('workloadActions.image.done', '{{container}}: {{from}} → {{to}}.', { container: res.container, from: res.previous, to: res.image })
    }),
    onSuccess: (message) => {
      qc.invalidateQueries({ queryKey: ['workload-describe', kind, namespace, name] })
      qc.invalidateQueries({ queryKey: ['resource-json', kind, namespace, name] })
      onDone(message)
    },
  })

  const ready = workloadActionReady({ action, object, readError, blocked, replicas, container, image })
  const errorText = run.error ? failureText(run.error) : undefined
  useAIContext({
    source: 'WorkloadActionDialog',
    part: false,
    summary: `${LABEL_EN[action]} confirm window — ${kind} ${namespace}/${name}`,
    data: {
      action, kind, namespace, name,
      argo_application: argo?.app, argo_blocked: blocked || undefined,
      replicas_now: action === 'scale' ? specReplicas(object) : undefined, replicas_new: action === 'scale' ? replicas : undefined, hpa: hpaName ?? undefined, hpa_unread: hpaUnread || undefined,
      container: action === 'image' ? container : undefined, image_now: action === 'image' ? currentImage : undefined, image_new: action === 'image' ? image : undefined,
      read_error: readError ? failureText(readError) : undefined, error: errorText,
    },
  }, [action, kind, namespace, name, argo?.app, blocked, object, replicas, hpaName, hpaUnread, container, currentImage, image, readError, errorText])

  const title = {
    restart: tr('workloadActions.restart.title', 'Restart {{kind}}', { kind }),
    scale: tr('workloadActions.scale.title', 'Scale {{kind}}', { kind }),
    image: tr('workloadActions.image.title', 'Set image of {{kind}}', { kind }),
  }[action]
  const confirm = {
    restart: tr('workloadActions.restart.label', 'Restart'),
    scale: tr('workloadActions.scale.label', 'Scale'),
    image: tr('workloadActions.image.label', 'Set image'),
  }[action]

  return (
    <Dialog
      // a restart only asks; scale and image take what is typed
      alert={action === 'restart'}
      describedBy={action === 'restart' ? questionId : undefined}
      size="sm"
      title={title}
      subtitle={`${namespace}/${name}`}
      onClose={onClose}
      busy={run.isPending}
      testId="workload-action-dialog"
      footer={
        <>
          <ActionButton size="small" className="hit-area-40" onClick={onClose} disabled={run.isPending} data-testid="workload-action-cancel" data-initial-focus={action === 'restart' ? '' : undefined}>
            {blocked ? tr('common.close', 'Close') : tr('common.cancel', 'Cancel')}
          </ActionButton>
          {!blocked && (
            <ActionButton size="small" variant="brandSolid" loading={run.isPending} disabled={!ready || run.isPending} onClick={() => { run.reset(); run.mutate() }} data-testid="workload-action-confirm">
              {confirm}
            </ActionButton>
          )}
        </>
      }
    >
      <WorkloadActionBody
        action={action}
        questionId={questionId}
        kind={kind}
        namespace={namespace}
        name={name}
        object={object}
        readError={readError}
        argoApp={argo?.app ?? null}
        blocked={blocked}
        hpaName={hpaName}
        hpaUnread={hpaUnread}
        replicas={replicas}
        onReplicas={setReplicas}
        container={container}
        onContainer={(c) => { setContainer(c); setImage(null) }}
        image={image}
        onImage={setImage}
        busy={run.isPending}
        error={run.error}
      />
    </Dialog>
  )
}
