import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import CustomDropdown from '@/components/CustomDropdown'
import PodLogView from '@/components/logs/PodLogView'
import { WORKLOAD_LOG_KINDS } from '@/components/logs/logStream'
import { useAIContext } from '@/hooks/useAIContext'
import { InfoSection } from './DetailCommon'
import { podLogTail, type PodLogRead } from './podLogTail'

interface Props {
  kind: string
  namespace?: string
  name: string
  containerNames?: string[]
}

/** A workload drawer's logs: the logs of its pods (at most ten) followed together in one stream, opened when the person asks. */
export default function WorkloadLogsSection({ kind, namespace, name, containerNames = [] }: Props) {
  const { t } = useTranslation()
  const [container, setContainer] = useState('')
  const [read, setRead] = useState<PodLogRead>({ shown: false, data: undefined })
  useEffect(() => {
    if (!containerNames.includes(container) && containerNames.length > 0) setContainer(containerNames[0])
  }, [container, containerNames])
  const shown = read.shown && !!read.view
  const layer = useMemo(
    () => (shown ? { source: 'WorkloadLogs', part: true, summary: `${kind} ${name} pod logs (${read.view?.pods?.length ?? 0} pods)`, data: { workload: `${kind}/${name}`, ...podLogTail(read) } } : null),
    [shown, kind, name, read],
  )
  useAIContext(layer, [layer])

  if (!namespace || !WORKLOAD_LOG_KINDS.includes(kind)) return null
  return (
    <div data-diagnosis-target="logs">
      <InfoSection title="Logs">
        <PodLogView
          size="sm"
          manual
          defaultMode="follow"
          namespace={namespace}
          workload={{ kind, name }}
          container={container}
          onRead={setRead}
          leading={
            <CustomDropdown
              size="sm"
              className="w-40"
              testId="workload-logs-container"
              value={container}
              onChange={setContainer}
              placeholder={t('logs.container', { defaultValue: 'Container' })}
              options={containerNames.map((n) => ({ value: n, label: n }))}
            />
          }
        />
      </InfoSection>
    </div>
  )
}
