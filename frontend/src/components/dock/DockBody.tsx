import { useMemo, useState, type ComponentType, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { fromParam } from '@/components/detailParam'
import { ResourceDetailContext, useResourceDetail } from '@/components/ResourceDetailContext'
import type { LogKeep } from '@/components/logs/logKeep'
import { LogScopeContext } from '@/components/logs/logRequest'
import { podLogTail, type PodLogRead } from '@/components/logs/logLayer'
import PodLogView from '@/components/logs/PodLogView'
import NodeShellTerminal from '@/components/NodeShellTerminal'
import PodDebugTerminal from '@/components/PodDebugTerminal'
import PodExecTerminal from '@/components/PodExecTerminal'
import { IconButton } from '@/components/ui/IconButton'
import { X } from '@/components/ui/icons'
import { AsPartContext } from '@/hooks/aiPart'
import { useAIContext } from '@/hooks/useAIContext'
import type { DockStore } from './DockContext'
import { DockWindowContext, type DockWindowFrame } from './DockWindowContext'
import { logsTarget, windowTitle, type DockWindow, type TerminalStatus } from './dockModel'

interface Props {
  window: DockWindow
  shown: boolean
  actions: ReactNode
  /** A log window's lines and settings, held by the window while this body is away. */
  keep: LogKeep | null
  store: DockStore
  detail?: ComponentType
  onStatus: (status: TerminalStatus) => void
  onClose: () => void
}

/** What a Dock window holds. Loaded when the first window opens: it carries xterm. */
export default function DockBody({ window: w, shown, actions, keep, store, detail: Detail, onStatus, onClose }: Props) {
  if (w.kind === 'detail') return Detail ? <DetailBody window={w} store={store} actions={actions} detail={Detail} onClose={onClose} /> : null
  if (w.kind === 'logs') return keep ? <LogsBody window={w} keep={keep} actions={actions} onClose={onClose} /> : null
  const { spec } = w
  const common = { clusterId: w.cluster, shown, actions, onStatus, onClose }
  if (spec.mode === 'node') {
    return <NodeShellTerminal {...common} nodeName={spec.node} namespace={spec.namespace} image={spec.image} />
  }
  if (spec.mode === 'debug') {
    return <PodDebugTerminal {...common} podName={spec.pod} namespace={spec.namespace} target={spec.target} image={spec.image} />
  }
  return (
    <PodExecTerminal
      {...common}
      mode={spec.mode}
      podName={spec.pod}
      namespace={spec.namespace}
      container={spec.container}
      command={spec.mode === 'shell' ? spec.command : undefined}
    />
  )
}

interface DetailProps {
  window: Extract<DockWindow, { kind: 'detail' }>
  store: DockStore
  actions: ReactNode
  detail: ComponentType
  onClose: () => void
}

// drawn only while the window is shown: leaving ends its reads and its watch
function DetailBody({ window: w, store, actions, detail: Detail, onClose }: DetailProps) {
  // a link inside the window opens the drawer
  const { open } = useResourceDetail()
  const target = useMemo(() => fromParam(w.spec.param, w.spec.api || null), [w.spec])
  const detail = { target, open, close: onClose, goBack: () => {}, canGoBack: false }
  const frame: DockWindowFrame = {
    instance: w.instance,
    cluster: w.cluster,
    tab: w.tab,
    setTab: (tab) => store.setTab(w.instance, tab),
    draft: () => store.draftOf(w.instance),
    setDraft: (draft) => store.setDraft(w.instance, draft),
    actions,
  }
  return (
    <ResourceDetailContext.Provider value={detail}>
      <DockWindowContext.Provider value={frame}>
        <LogScopeContext.Provider value={w.instance}>
          <AsPartContext.Provider value>
            <Detail />
          </AsPartContext.Provider>
        </LogScopeContext.Provider>
      </DockWindowContext.Provider>
    </ResourceDetailContext.Provider>
  )
}

interface LogsProps {
  window: Extract<DockWindow, { kind: 'logs' }>
  keep: LogKeep
  actions: ReactNode
  onClose: () => void
}

// drawn only while the window is shown: leaving closes its stream, and `keep` holds the lines
function LogsBody({ window: w, keep, actions, onClose }: LogsProps) {
  const { t } = useTranslation()
  const { spec, cluster } = w
  const [read, setRead] = useState<PodLogRead>({ shown: false, data: undefined })
  const layer = useMemo(
    () => (read.shown && read.view ? { source: 'DockLogs', part: true, summary: `${logsTarget(spec)} logs (${spec.container})`, data: { [spec.workload ? 'workload' : 'pod']: `${spec.namespace}/${logsTarget(spec)}`, cluster, ...podLogTail(read) } } : null),
    [read, spec, cluster],
  )
  useAIContext(layer, [layer])

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-stroke-neutral-muted px-4 py-2">
        <p className="min-w-0 text-sm font-semibold text-fg-neutral [overflow-wrap:anywhere]">{windowTitle(w)}</p>
        <div className="flex items-center gap-2">
          {actions}
          <IconButton className="shrink-0" hitArea icon={<X className="w-4 h-4" />} aria-label={t('common.close', { defaultValue: 'Close' })} onClick={onClose} />
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-3">
        <PodLogView
          namespace={spec.namespace}
          pod={spec.pod}
          workload={spec.workload}
          container={spec.container}
          defaultMode="follow"
          clusterId={cluster}
          keep={keep}
          onRead={setRead}
        />
      </div>
    </div>
  )
}
