import { useEffect, useRef, useState } from 'react'
import Select from '@/components/ui/Select'
import { InfoSection } from './DetailCommon'
import { LogFilesView, LogSourceToggle, type LogSource } from '@/components/LogFilesView'
import { LogSearchView } from '@/components/LogSearchView'
import PodLogView from '@/components/logs/PodLogView'
import { useDock } from '@/components/dock/DockContext'
import { useCluster } from '@/contexts/ClusterContext'
import { useLogSearchAvailable } from '@/hooks/useLogSearchAvailable'
import { useLogFilesAvailable } from '@/hooks/useLogFilesAvailable'

import type { PodLogRead } from './podLogTail'

interface Props {
  name: string
  namespace: string
  containerNames: string[]
  /** told what the log view shows, so the Pod's chat layer can hold its tail */
  onRead?: (read: PodLogRead) => void
}

export default function PodLogsSection({ name, namespace, containerNames, onRead }: Props) {
  const [logContainer, setLogContainer] = useState<string>('')
  const { openLogs } = useDock()
  const { currentCluster } = useCluster()
  const logSectionRef = useRef<HTMLDivElement>(null)
  const logFilesAvailable = useLogFilesAvailable(namespace)
  const logSearchAvailable = useLogSearchAvailable()
  const [logSource, setLogSource] = useState<LogSource>('stdout')
  const showLogFiles = logFilesAvailable && logSource === 'files'
  const showLogSearch = logSearchAvailable && logSource === 'search'
  const logSources: LogSource[] = ['stdout', ...(logFilesAvailable ? (['files'] as const) : []), ...(logSearchAvailable ? (['search'] as const) : [])]

  useEffect(() => {
    if (!logContainer && containerNames.length > 0) {
      setLogContainer(containerNames[0])
    }
  }, [logContainer, containerNames])

  const picker = (
    <Select
      size="xsmall"
      className="w-40"
      testId="pod-logs-container"
      value={logContainer}
      onChange={setLogContainer}
      options={containerNames.map((n: string) => ({ value: n, label: n }))}
    />
  )

  return (
    <div ref={logSectionRef} data-diagnosis-target="logs">
      <InfoSection title="Logs">
        <div className="space-y-3">
          {logSources.length > 1 && <LogSourceToggle size="sm" value={logSource} onChange={setLogSource} sources={logSources} />}
          {showLogSearch ? (
            <LogSearchView size="sm" namespace={namespace} pod={name} container={logContainer} leading={picker} />
          ) : showLogFiles ? (
            <LogFilesView size="sm" namespace={namespace} pod={name} container={logContainer} leading={picker} />
          ) : (
            <PodLogView
              size="sm"
              manual
              defaultMode="once"
              namespace={namespace}
              pod={name}
              container={logContainer}
              leading={picker}
              onRead={onRead}
              listenForRequests
              onContainer={setLogContainer}
              onPin={(settings) => openLogs(currentCluster, { namespace, pod: name, container: logContainer }, settings)}
            />
          )}
        </div>
      </InfoSection>
    </div>
  )
}
