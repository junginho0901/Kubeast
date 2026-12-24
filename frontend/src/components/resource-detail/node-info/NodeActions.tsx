import { useId } from 'react'
import { AlertTriangle, CheckCircle2, Clock } from '@/components/ui/icons'
import { ActionFailure } from '@/components/ActionFailure'
import { Callout } from '@/components/ui/Callout'
import { Dialog, DialogOverlay } from '@/components/ui/Dialog'
import { ProgressBar } from '@/components/ui/ProgressBar'
import { ProgressCircle } from '@/components/ui/ProgressCircle'
import NodeShellTerminal from '@/components/NodeShellTerminal'
import { useAIContext } from '@/hooks/useAIContext'
import { usePermission } from '@/hooks/usePermission'
import { useClusterFeatures } from '@/hooks/usePrometheusQuery'
import { nodeShellOff } from '@/utils/features'
import type { useNodeData } from './useNodeData'
import { Tx } from '../DetailCommon'
import { useDetailLabel } from '../useDetailLabel'
import { ActionButton } from '@/components/ui/ActionButton'
import { DialogSurface } from '@/components/ui/DialogSurface'

type NodeData = ReturnType<typeof useNodeData>

interface NodeActionsProps {
  name: string
  tr: (key: string, fallback: string, opts?: Record<string, any>) => string
  data: NodeData
}

export default function NodeActions({ name, tr, data }: NodeActionsProps) {
  const questionId = useId()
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
    ? { icon: CheckCircle2, label: tr('nodes.drain.status.success', 'Completed'), tone: 'positive' as const }
    : drainStatus === 'error'
    ? { icon: AlertTriangle, label: tr('nodes.drain.status.error', 'Failed'), tone: 'critical' as const }
    : drainStatus === 'interrupted'
    ? { icon: AlertTriangle, label: tr('nodes.drain.status.interrupted', 'Interrupted'), tone: 'warning' as const }
    : drainStatus === 'draining'
    ? { icon: Clock, label: tr('nodes.drain.status.draining', 'Draining'), tone: 'informative' as const }
    : { icon: Clock, label: tr('nodes.drain.status.pending', 'Queued'), tone: 'neutral' as const }
  const drainEndedShort = drainStatus === 'interrupted' || drainStatus === 'error'

  return (
    <>
      {/* Action Buttons */}
      {(has('resource.node.cordon') || has('resource.node.drain') || maySeeShell) && (
        <div className="flex flex-wrap gap-2">
          {has('resource.node.cordon') && (
            <ActionButton
              onClick={() => { cordonMut.reset(); uncordonMut.reset(); if (nodeDescribe.unschedulable) uncordonMut.mutate(name); else cordonMut.mutate(name) }}
              disabled={isSchedulingMut || isDrainMut}
              loading={isSchedulingMut}
              size="xsmall"
            >
              {nodeDescribe.unschedulable ? tr('nodes.actions.uncordon', 'Uncordon') : tr('nodes.actions.cordon', 'Cordon')}
            </ActionButton>
          )}
          {has('resource.node.drain') && (
            <ActionButton
              onClick={() => { setDrainDialogOpen(true); setDrainError(null) }}
              disabled={isDrainMut || isSchedulingMut}
              loading={isDrainMut}
              size="xsmall"
            >
              {tr('nodes.actions.drain', 'Drain')}
            </ActionButton>
          )}
          {maySeeShell && nodeShellSettings.isEnabled && (
            <ActionButton
              onClick={() => setShowNodeShell(true)}
              disabled={!isLinuxNode}
              title={isLinuxNode ? undefined : dl('Linux only')}
              size="xsmall"
            >
              {tr('nodes.actions.debug', 'Debug')}
            </ActionButton>
          )}
        </div>
      )}

      <ActionFailure error={cordonMut.error ?? uncordonMut.error} action="change" testId="node-cordon-error" />

      {/* Drain Status Banner */}
      {showDrainStatus && (
        <Callout
          data-testid="node-drain-status"
          tone={drainMeta.tone}
          icon={drainStatus === 'draining' ? <ProgressCircle /> : <drainMeta.icon />}
        >
            <span className="text-xs font-semibold"><Tx text="Drain: {{status}}" values={{ status: drainMeta.label }} /></span>
            {drainStatus === 'draining' && drainPods && (
              <div className="mt-1 space-y-1 text-xs text-fg-neutral-muted">
                <div>{tr('nodes.drain.status.pods', '{{done}} of {{total}} pods evicted', drainPods)}</div>
                <ProgressBar aria-label={tr('nodes.drain.status.pods', '{{done}} of {{total}} pods evicted', drainPods)} value={drainPods.done} max={drainPods.total} />
              </div>
            )}
            {drainStatus === 'interrupted' && (
              <div className="mt-1 text-xs text-fg-warning-strong">{tr('nodes.drain.status.interruptedMessage', 'The server running this drain stopped before it finished. Pods may still be on the node.')}</div>
            )}
            {drainError && <div className="mt-1 text-xs text-fg-critical-contrast">{drainError}</div>}
            {drainEndedShort && drainCordoned && (
              <div data-testid="node-drain-cordoned" className="mt-1 text-xs text-fg-neutral">
                {drainCordoned.length > 0
                  ? tr('nodes.drain.status.stillCordoned', 'Still cordoned: {{nodes}}', { nodes: drainCordoned.join(', ') })
                  : tr('nodes.drain.status.notCordoned', 'No node is left cordoned.')}
              </div>
            )}
            {drainStatus === 'interrupted' && has('resource.node.drain') && (
              <ActionButton size="xsmall" className="mt-2" data-testid="node-drain-start-again" onClick={startDrain} disabled={isDrainMut || isSchedulingMut}>
                {tr('nodes.drain.status.startAgain', 'Start again')}
              </ActionButton>
            )}
        </Callout>
      )}

      {/* Drain Confirm Dialog */}
      <Dialog
        alert
        size="smd"
        open={drainDialogOpen}
        describedBy={`${questionId} ${questionId}-warning`}
        title={tr('nodes.drain.title', 'Drain node')}
        onClose={() => setDrainDialogOpen(false)}
        footer={
          <>
            <ActionButton size="small" className="hit-area-40" onClick={() => setDrainDialogOpen(false)} data-initial-focus=""><Tx>Cancel</Tx></ActionButton>
            <ActionButton size="small" variant="criticalSolid" onClick={() => { setDrainStatus('pending'); setDrainDialogOpen(false); drainMut.mutate(name) }} disabled={isDrainMut}><Tx>Drain</Tx></ActionButton>
          </>
        }
      >
        <p id={questionId} className="text-sm text-fg-neutral break-words">{tr('nodes.drain.confirm', 'Drain node {{name}}?', { name })}</p>
        <p id={`${questionId}-warning`} className="text-sm text-fg-neutral-muted mt-3 break-words">{tr('nodes.drain.warning', 'Draining will evict pods from this node. Be sure you understand the impact before continuing.')}</p>
        {drainError && <div className="mt-4 text-sm text-fg-critical">{drainError}</div>}
      </Dialog>

      {/* Node Shell */}
      {showNodeShell && (
        <DialogOverlay onClose={() => setShowNodeShell(false)} label={tr('nodes.shell.windowLabel', 'Node shell {{name}}', { name })}>
          <DialogSurface className="w-full max-w-5xl h-[80vh] overflow-hidden" onClick={e => e.stopPropagation()}>
            <NodeShellTerminal
              nodeName={name}
              namespace={nodeShellSettings.namespace}
              image={nodeShellSettings.linuxImage}
              onClose={() => setShowNodeShell(false)}
            />
          </DialogSurface>
        </DialogOverlay>
      )}
    </>
  )
}
