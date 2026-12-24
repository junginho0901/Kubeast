import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Bug } from '@/components/ui/icons'
import { Dialog, DialogOverlay } from '@/components/ui/Dialog'
import Select from '@/components/ui/Select'
import PodDebugTerminal from '@/components/PodDebugTerminal'
import { useCanI } from '@/hooks/useCanCreate'
import { useClusterFeatures } from '@/hooks/usePrometheusQuery'
import { debugButtonShown, debugDrawn, debugNoImageNoteShown, debugRunsAs } from '@/utils/podDebugStatus'
import { Table, TableBody, TableHead } from '@/components/ui/Table'
import { ActionButton } from '@/components/ui/ActionButton'
import { DialogSurface } from '@/components/ui/DialogSurface'

interface Props {
  name: string
  namespace: string
  /** The drawer's own describe answer, undefined when that read failed: asked here too, the failed read would start again each time the drawer draws this. */
  describe: PodDescribe | undefined
}

interface PodDescribe {
  phase?: string
  containers?: Parameters<typeof debugRunsAs>[0]
  ephemeral_containers?: unknown
}

interface EphemeralRow {
  name: string
  image?: string
  target?: string
  state?: string
}

/**
 * The Pod drawer's Debug button and its Debug containers table. Where the chart leaves podDebug off the section is
 * not drawn at all, and nothing is asked of the server for it. The permission is resource.pod.debug and the cluster's
 * own answer for patching this pod's ephemeralcontainers; a person without either sees no button.
 */
export default function PodDebugSection({ name, namespace, describe }: Props) {
  const { data: features } = useClusterFeatures()
  if (!debugDrawn(features)) return null
  return <PodDebugOn name={name} namespace={namespace} describe={describe} images={features?.podDebug?.images ?? []} />
}

function PodDebugOn({ name, namespace, describe, images }: Props & { images: string[] }) {
  const { t } = useTranslation()
  const tr = (k: string, fb: string, o?: Record<string, unknown>) => t(k, { defaultValue: fb, ...o })
  const canDebug = useCanI('resource.pod.debug', 'patch', { group: '', resource: 'pods', subresource: 'ephemeralcontainers', namespace, name })
  // the shell is opened through pods/attach: without that right in the cluster nothing is added. The Kubeast key is the
  // debug key alone (the one the server asks), so a role with the debug key and no exec key still sees the button.
  const canAttach = useCanI('resource.pod.debug', 'create', { group: '', resource: 'pods', subresource: 'attach', namespace, name })
  const [asking, setAsking] = useState(false)
  const [choice, setChoice] = useState<{ target: string; image: string } | null>(null)
  const [open, setOpen] = useState<{ target: string; image: string } | null>(null)
  const containers: string[] = ((describe?.containers ?? []) as Array<{ name: string }>).map((c) => c.name)
  const rows = (describe?.ephemeral_containers ?? []) as EphemeralRow[]

  return (
    <div data-testid="pod-debug-section" className="space-y-2">
      {debugButtonShown({ canDebug: canDebug && canAttach, phase: describe?.phase, containers: containers.length, images: images.length }) && (
        <ActionButton
          size="xsmall"
          data-testid="pod-debug-button"
          onClick={() => { setChoice({ target: containers[0], image: images[0] }); setAsking(true) }}
        >
          <Bug className="w-3.5 h-3.5" />
          Debug
        </ActionButton>
      )}
      {debugNoImageNoteShown({ canDebug: canDebug && canAttach, phase: describe?.phase, containers: containers.length, images: images.length }) && (
        <p className="text-xs text-fg-neutral-muted" data-testid="pod-debug-no-image">
          {tr('podDebug.noImage', "No debug image is allowed by the server's settings (podDebug.images is empty), so Debug is not offered.")}
        </p>
      )}
      {rows.length > 0 && (
        <div data-testid="pod-debug-containers">
          <p className="text-xs font-semibold text-fg-neutral-muted">Debug containers</p>
          <Table size="dense" className="mt-1">
            <TableHead>
              <tr className="text-left text-fg-neutral-muted">
                <th className="py-1 pr-3 font-medium">{tr('podDebug.col.name', 'Name')}</th>
                <th className="py-1 pr-3 font-medium">{tr('podDebug.col.image', 'Image')}</th>
                <th className="py-1 pr-3 font-medium">{tr('podDebug.col.target', 'Target')}</th>
                <th className="py-1 font-medium">{tr('podDebug.col.state', 'State')}</th>
              </tr>
            </TableHead>
            <TableBody divided={false}>
              {rows.map((r) => (
                <tr key={r.name} className="border-t border-stroke-neutral-muted">
                  <td className="py-1 pr-3 font-mono break-all">{r.name}</td>
                  <td className="py-1 pr-3 font-mono break-all">{r.image ?? '-'}</td>
                  <td className="py-1 pr-3 break-all">{r.target ?? '-'}</td>
                  <td className="py-1">{r.state ?? '-'}</td>
                </tr>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      {asking && choice && (
        <Dialog
          size="smd"
          title={tr('podDebug.dialogLabel', 'Debug {{name}}', { name })}
          onClose={() => setAsking(false)}
          footer={
            <>
              <ActionButton size="small" className="hit-area-40" onClick={() => setAsking(false)}>{tr('common.cancel', 'Cancel')}</ActionButton>
              <ActionButton size="small" variant="brandSolid" data-testid="pod-debug-confirm" onClick={() => { setOpen(choice); setAsking(false) }}>
                Add and open
              </ActionButton>
            </>
          }
        >
          <div className="space-y-4">
            <div className="text-xs text-fg-neutral-muted">
              {tr('podDebug.target', 'Target container')}
              <Select
                className="mt-1 w-full"
                size="small"
                wrap
                placement="auto"
                testId="pod-debug-target"
                ariaLabel={tr('podDebug.target', 'Target container')}
                value={choice.target}
                onChange={(target) => setChoice({ ...choice, target })}
                options={containers.map((c) => ({ value: c, label: c }))}
              />
            </div>
            <div className="text-xs text-fg-neutral-muted">
              {tr('podDebug.image', 'Image')}
              <Select
                className="mt-1 w-full"
                size="small"
                wrap
                placement="auto"
                testId="pod-debug-image"
                ariaLabel={tr('podDebug.image', 'Image')}
                value={choice.image}
                onChange={(image) => setChoice({ ...choice, image })}
                options={images.map((i) => ({ value: i, label: i }))}
              />
            </div>
            <p role="alert" className="text-xs text-fg-warning-contrast" data-testid="pod-debug-warning">
              {tr('podDebug.warning', 'This adds a container to the pod. Kubernetes cannot remove it: it stays listed until the pod is replaced.')}
            </p>
            <p role="alert" className="text-xs text-fg-warning-contrast" data-testid="pod-debug-reads">
              {(() => {
                const user = debugRunsAs(describe?.containers, choice.target)
                return user === null
                  ? tr('podDebug.readsNone', "The pod names no user for the target, so it runs as 65532. It sees that program's files only if the program runs as 65532 too.")
                  : tr('podDebug.readsAs', "The pod names user {{user}} for the target, so it runs as {{user}}. It can read that program's environment and files, Secrets included, and can stop it.", { user })
              })()}
            </p>
            <p className="text-xs text-fg-neutral-muted">
              {tr('podDebug.noRoot', 'It runs without root, so it may not read the files of a program that runs as root.')}
            </p>
            <p className="text-xs text-fg-neutral-muted">
              {tr('podDebug.pullNote', 'If the image cannot be pulled, the container stays in the pod and shows why.')}
            </p>
          </div>
        </Dialog>
      )}
      {open && (
        <DialogOverlay onClose={() => setOpen(null)} label={tr('podDebug.windowLabel', 'Debug {{name}}', { name })}>
          <DialogSurface className="w-full max-w-4xl h-[70vh] overflow-hidden" onClick={(e) => e.stopPropagation()}>
            <PodDebugTerminal podName={name} namespace={namespace} target={open.target} image={open.image} onClose={() => setOpen(null)} />
          </DialogSurface>
        </DialogOverlay>
      )}
    </div>
  )
}
