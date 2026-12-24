import { AlertTriangle, CheckCircle2, Clock, Loader2 } from 'lucide-react'
import { ActionFailure } from '@/components/ActionFailure'
import { DialogClose } from '@/components/DialogClose'
import { modalButton } from '@/components/modalStyles'
import { ModalOverlay } from '@/components/ModalOverlay'
import NodeShellTerminal from '@/components/NodeShellTerminal'
import { useAIContext } from '@/hooks/useAIContext'
import { usePermission } from '@/hooks/usePermission'
import { useClusterFeatures } from '@/hooks/usePrometheusQuery'
import { nodeShellOff } from '@/utils/features'
import type { useNodeData } from './useNodeData'
import { Tx } from '../DetailCommon'
import { useDetailLabel } from '../useDetailLabel'

type NodeData = ReturnType<typeof useNodeData>

interface NodeActionsProps {
  name: string
  tr: (key: string, fallback: string, opts?: Record<string, any>) => string
  data: NodeData
}

export default function NodeActions({ name, tr, data }: NodeActionsProps) {
  const dl = useDetailLabel()
  const { has } = usePermission()
  const features = useClusterFeatures().data
  const maySeeShell = has('resource.node.shell') && !nodeShellOff(features)
  const {
    nodeDescribe,
    cordonMut,
    uncordonMut,
    drainMut,
    isSchedulingMut,
    isDrainMut,
    drainDialogOpen,
    setDrainDialogOpen,
    drainStatus,
    setDrainStatus,
    drainError,
    setDrainError,
    drainCordoned,
    drainPods,
    startDrain,
    drainId,
    showNodeShell,
    setShowNodeShell,
    nodeShellSettings,
    isLinuxNode,
  } = data

  // the drain confirmation and the node shell window: which node, not the terminal's output
  useAIContext(drainDialogOpen || showNodeShell ? {
    source: 'NodeActions',
    summary: drainDialogOpen ? `drain confirm window — Node ${name}` : `node shell window — Node ${name}`,
    data: { action: drainDialogOpen ? 'drain' : 'node shell', kind: 'Node', name, error: drainDialogOpen ? drainError || undefined : undefined },
  } : null, [drainDialogOpen, showNodeShell, name, drainError])

  const showDrainStatus = drainStatus !== 'idle' || !!drainId || !!drainError
  const drainMeta = drainStatus === 'success'
    ? { icon: CheckCircle2, label: tr('nodes.drain.status.success', 'Completed'), tone: 'text-drain-status-completed', bg: 'bg-drain-surface-completed/10', border: 'border-drain-border-completed/20' }
    : drainStatus === 'error'
    ? { icon: AlertTriangle, label: tr('nodes.drain.status.error', 'Failed'), tone: 'text-drain-status-failed', bg: 'bg-drain-surface-failed/10', border: 'border-drain-border-failed/20' }
    : drainStatus === 'interrupted'
    ? { icon: AlertTriangle, label: tr('nodes.drain.status.interrupted', 'Interrupted'), tone: 'text-drain-status-interrupted', bg: 'bg-drain-surface-warning/10', border: 'border-drain-border-warning/20' }
    : drainStatus === 'draining'
    ? { icon: Loader2, label: tr('nodes.drain.status.draining', 'Draining'), tone: 'text-drain-status-active', bg: 'bg-drain-surface-active/10', border: 'border-drain-border-active/20' }
    : { icon: Clock, label: tr('nodes.drain.status.pending', 'Queued'), tone: 'text-drain-status-queued', bg: 'bg-drain-surface-warning/10', border: 'border-drain-border-warning/20' }
  const drainEndedShort = drainStatus === 'interrupted' || drainStatus === 'error'

  return (
    <>
      {/* Action Buttons */}
      {(has('resource.node.cordon') || has('resource.node.drain') || maySeeShell) && (
        <div className="flex flex-wrap gap-2">
          {has('resource.node.cordon') && (
            <button
              onClick={() => { cordonMut.reset(); uncordonMut.reset(); if (nodeDescribe.unschedulable) uncordonMut.mutate(name); else cordonMut.mutate(name) }}
              disabled={isSchedulingMut || isDrainMut}
              className="btn-row disabled:opacity-60"
            >
              {isSchedulingMut ? (nodeDescribe.unschedulable ? tr('nodes.actions.uncordoning', 'Uncordoning...') : tr('nodes.actions.cordoning', 'Cordoning...'))
                : (nodeDescribe.unschedulable ? tr('nodes.actions.uncordon', 'Uncordon') : tr('nodes.actions.cordon', 'Cordon'))}
            </button>
          )}
          {has('resource.node.drain') && (
            <button
              onClick={() => { setDrainDialogOpen(true); setDrainError(null) }}
              disabled={isDrainMut || isSchedulingMut}
              className="btn-row disabled:opacity-60"
            >
              {isDrainMut ? tr('nodes.actions.draining', 'Draining...') : tr('nodes.actions.drain', 'Drain')}
            </button>
          )}
          {maySeeShell && nodeShellSettings.isEnabled && (
            <button
              onClick={() => setShowNodeShell(true)}
              disabled={!isLinuxNode}
              title={isLinuxNode ? undefined : dl('Linux only')}
              className="btn-row disabled:opacity-60"
            >
              {tr('nodes.actions.debug', 'Debug')}
            </button>
          )}
        </div>
      )}

      <ActionFailure error={cordonMut.error ?? uncordonMut.error} action="change" testId="node-cordon-error" />

      {/* Drain Status Banner */}
      {showDrainStatus && (
        <div data-testid="node-drain-status" className={`callout px-3 py-2 ${drainMeta.bg} ${drainMeta.border}`}>
          <drainMeta.icon className={`w-4 h-4 mt-0.5 ${drainMeta.tone} ${drainStatus === 'draining' ? 'animate-spin' : ''}`} />
          <div className="flex-1">
            <span className={`text-xs font-semibold ${drainMeta.tone}`}><Tx text="Drain: {{status}}" values={{ status: drainMeta.label }} /></span>
            {drainStatus === 'draining' && drainPods && (
              <div className="mt-1 text-xs text-slate-300">{tr('nodes.drain.status.pods', '{{done}} of {{total}} pods evicted', drainPods)}</div>
            )}
            {drainStatus === 'interrupted' && (
              <div className="mt-1 text-xs text-notice-text-warning-detail">{tr('nodes.drain.status.interruptedMessage', 'The server running this drain stopped before it finished. Pods may still be on the node.')}</div>
            )}
            {drainError && <div className="mt-1 text-xs text-notice-text-failed-detail">{drainError}</div>}
            {drainEndedShort && drainCordoned && (
              <div data-testid="node-drain-cordoned" className="mt-1 text-xs text-slate-300">
                {drainCordoned.length > 0
                  ? tr('nodes.drain.status.stillCordoned', 'Still cordoned: {{nodes}}', { nodes: drainCordoned.join(', ') })
                  : tr('nodes.drain.status.notCordoned', 'No node is left cordoned.')}
              </div>
            )}
            {drainStatus === 'interrupted' && has('resource.node.drain') && (
              <button type="button" className="btn-row mt-2" data-testid="node-drain-start-again" onClick={startDrain} disabled={isDrainMut || isSchedulingMut}>
                {tr('nodes.drain.status.startAgain', 'Start again')}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Drain Confirm Dialog */}
      {drainDialogOpen && (
        <ModalOverlay onClose={() => setDrainDialogOpen(false)}>
          <div className="dialog relative w-full max-w-lg p-5" onClick={e => e.stopPropagation()}>
            <h2 className="text-lg font-semibold text-ink mb-3 pr-10">{tr('nodes.drain.title', 'Drain node')}</h2>
            <p className="text-sm text-slate-300 break-words">{tr('nodes.drain.confirm', 'Are you sure you want to drain node {{name}}?', { name })}</p>
            <p className="text-sm text-slate-400 mt-3 break-words">{tr('nodes.drain.warning', 'Draining will evict pods from this node.')}</p>
            {drainError && <div className="mt-4 text-sm text-red-400">{drainError}</div>}
            <div className="mt-5 flex flex-wrap justify-end gap-2">
              <button className={modalButton.cancel} onClick={() => setDrainDialogOpen(false)}><Tx>Cancel</Tx></button>
              <button
                className={modalButton.danger}
                onClick={() => { setDrainStatus('pending'); setDrainDialogOpen(false); drainMut.mutate(name) }}
                disabled={isDrainMut}
              ><Tx>Drain</Tx></button>
            </div>
            <DialogClose onClose={() => setDrainDialogOpen(false)} />
          </div>
        </ModalOverlay>
      )}

      {/* Node Shell */}
      {showNodeShell && (
        <ModalOverlay onClose={() => setShowNodeShell(false)} label={tr('nodes.shell.windowLabel', 'Node shell {{name}}', { name })}>
          <div className="w-full max-w-5xl h-[80vh] dialog overflow-hidden" onClick={e => e.stopPropagation()}>
            <NodeShellTerminal
              nodeName={name}
              namespace={nodeShellSettings.namespace}
              image={nodeShellSettings.linuxImage}
              onClose={() => setShowNodeShell(false)}
            />
          </div>
        </ModalOverlay>
      )}
    </>
  )
}
