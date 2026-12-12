import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api } from '@/services/api'
import { CheckCircle, ChevronDown, Download, RefreshCw, Terminal, Waypoints } from 'lucide-react'
import CustomDropdown from '@/components/CustomDropdown'
import { InfoSection, InfoRow, KeyValueTags, ConditionsTable, EventsSection, SummaryBadge, StatusBadge, Th, NoneText, Tx } from './DetailCommon'
import { fmtRel, fmtTs } from './detailFormat'
import { ResourceLink } from './ResourceLink'
import { useDetailLabel } from './useDetailLabel'
import { useClusterFeatures, usePrometheusQueries } from '@/hooks/usePrometheusQuery'
import { PrometheusSection, MetricBar } from './PrometheusMetrics'
import { ModalOverlay } from '@/components/ModalOverlay'
import PodExecTerminal from '@/components/PodExecTerminal'
import { useAIContext } from '@/hooks/useAIContext'
import { useCanExecPod, useCanI } from '@/hooks/useCanCreate'
import { buildResourceLink } from '@/utils/resourceLink'
import { getVolumeDetail } from './pod-info/podInfoFormatters'
import ContainerCard from './pod-info/ContainerCard'
import { podDrawerStatus, podLastStates, podLastStateText, runningNotReady } from '@/pages/workloads/pods/podHelpers'
import ContainerResizeModal from './pod-info/ContainerResizeModal'
import { LogFilesView, LogSourceToggle, type LogSource } from '@/components/LogFilesView'
import { LogSearchView } from '@/components/LogSearchView'
import { useLogSearchAvailable } from '@/hooks/useLogSearchAvailable'
import { useLogFilesAvailable } from '@/hooks/useLogFilesAvailable'
import { useCluster } from '@/contexts/ClusterContext'
import { traceTemplates } from '@/utils/features'
import { fillTraceTemplate, podServiceName } from '@/utils/traceLinks'
import PolicyViolations from './PolicyViolations'
import { useDrawerFollowsEvents } from './useDrawerFollowsEvents'
import { failureText } from '@/utils/failureText'
import NetworkPolicies from './NetworkPolicies'
import NetworkFlows from './NetworkFlows'
import NetworkDrops from './NetworkDrops'
import TopTalkers from './TopTalkers'
import { DescribeFailure, DescribeStale } from './DescribeFailure'
import { useDismiss } from '@/hooks/useDismiss'
import { promString } from '@/utils/promString'

interface Props {
  name: string
  namespace: string
  rawJson?: Record<string, unknown>
  extraTabs?: { id: string; label: string; render: () => React.ReactNode }[]
}

export default function PodInfo({ name, namespace, rawJson }: Props) {
  const { t } = useTranslation()
  const tr = (k: string, fb: string, o?: Record<string, any>) => t(k, { defaultValue: fb, ...o })
  const dl = useDetailLabel()

  const [logContainer, setLogContainer] = useState<string>('')
  const [logLines, setLogLines] = useState(100)
  const [showLogs, setShowLogs] = useState(false)
  const logRef = useRef<HTMLDivElement>(null)
  const logFilesAvailable = useLogFilesAvailable(namespace)
  const logSearchAvailable = useLogSearchAvailable()
  const [logSource, setLogSource] = useState<LogSource>('stdout')
  const showLogFiles = logFilesAvailable && logSource === 'files'
  const showLogSearch = logSearchAvailable && logSource === 'search'
  const logSources: LogSource[] = ['stdout', ...(logFilesAvailable ? (['files'] as const) : []), ...(logSearchAvailable ? (['search'] as const) : [])]
  const [execTarget, setExecTarget] = useState<string | null>(null)
  const [resizeTarget, setResizeTarget] = useState<{ container: string; requests?: { cpu?: string; memory?: string } } | null>(null)
  const { data: features } = useClusterFeatures()
  const { currentCluster } = useCluster()
  const [execSelectContainer, setExecSelectContainer] = useState<string>('')
  const [execCommand, setExecCommand] = useState<string>('/bin/sh')
  const [isExecContainerOpen, setIsExecContainerOpen] = useState(false)
  const [isExecShellOpen, setIsExecShellOpen] = useState(false)
  const execContainerRef = useRef<HTMLDivElement>(null)
  const execShellRef = useRef<HTMLDivElement>(null)
  // the namespace counts too: the server keeps some to fewer people than the permission alone says
  const canExec = useCanExecPod(namespace, name)
  const canEditPod = useCanI('resource.pod.edit', 'patch', { group: '', resource: 'pods', namespace, name })

  const { data: podDescribe, isLoading, error: describeError, dataUpdatedAt } = useQuery({
    queryKey: ['pod-describe', namespace, name],
    queryFn: () => api.describePod(namespace, name),
    enabled: !!name && !!namespace,
    retry: false,
  })
  // A container that keeps crashing counts up BackOff on the event while the Pod reads the same. A mirror pod's events
  // name its static pod's UID, the mirror annotation, as the server keeps them.
  useDrawerFollowsEvents({ describeKey: ['pod-describe', namespace, name], answer: podDescribe, kind: 'Pod', namespace, name, uid: podDescribe?.annotations?.['kubernetes.io/config.mirror'] })

  const { data: logData, isFetching: logsFetching, refetch: refetchLogs, error: logsError } = useQuery({
    queryKey: ['pod-logs', namespace, name, logContainer, logLines],
    queryFn: () => api.getPodLogs(namespace, name, logContainer || undefined, logLines),
    enabled: showLogs && !!logContainer,
    staleTime: 5000,
  })

  // 플로팅 AI 위젯용 overlay — Pod 컨테이너/이벤트/conditions/로그
  const aiSnapshot = useMemo(() => {
    if (!name) return null
    const desc = podDescribe as
      | {
          phase?: string
          status?: string
          status_reason?: string
          status_message?: string
          conditions?: Array<{ type?: string; status?: string; reason?: string }>
          containers?: Array<Record<string, unknown>>
          init_containers?: Array<Record<string, unknown>>
          events?: Array<{ type?: string; reason?: string; message?: string; last_timestamp?: string }>
          volumes?: Array<Record<string, unknown>>
          qos_class?: string
          node_name?: string
          pod_ip?: string
          host_ip?: string
        }
      | undefined
    const events = desc?.events ?? []
    const containers = desc?.containers ?? []
    const restarts = containers.reduce((s, c) => s + Number((c.restart_count ?? 0) as number), 0)
    const notReady = containers.filter((c) => c.ready === false).length
    const prefix = notReady > 0 || restarts > 5 ? '⚠️ ' : ''
    const summary = `${prefix}Pod ${name} (${namespace}) — status ${desc?.status ?? 'Unknown'}, phase ${desc?.phase ?? 'Unknown'}, containers: ${containers.length}${notReady ? ` (NotReady ${notReady})` : ''}, restart ${restarts}, events ${events.length}`

    const tail = typeof logData === 'string' && logData.length > 1500 ? logData.slice(-1500) : logData

    return {
      source: 'PodInfo' as const,
      summary,
      data: {
        kind: 'Pod',
        name,
        namespace,
        _link: buildResourceLink('Pod', namespace, name),
        phase: desc?.phase,
        status: desc?.status,
        status_reason: desc?.status_reason,
        status_message: desc?.status_message,
        last_states: podLastStates(containers),
        qos_class: desc?.qos_class,
        node_name: desc?.node_name,
        pod_ip: desc?.pod_ip,
        host_ip: desc?.host_ip,
        conditions: desc?.conditions?.slice(0, 8),
        containers: containers.slice(0, 10).map((c) => ({
          name: c.name,
          image: c.image,
          ready: c.ready,
          restart_count: c.restart_count,
          state: c.state,
        })),
        init_containers: desc?.init_containers?.slice(0, 5),
        volume_count: desc?.volumes?.length,
        recent_events: events.slice(0, 10).map((e) => ({
          type: e.type,
          reason: e.reason,
          message: e.message,
          last_timestamp: e.last_timestamp,
        })),
        ...(showLogs && tail ? { log_tail: tail } : {}),
      },
    }
  }, [name, namespace, podDescribe, logData, showLogs])

  useAIContext(aiSnapshot, [aiSnapshot])

  const logSectionRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (logData && logRef.current) {
      logRef.current.scrollTo({ top: logRef.current.scrollHeight, behavior: 'smooth' })
      logSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
    }
  }, [logData])

  const spec = (rawJson?.spec ?? {}) as Record<string, unknown>
  const status = (rawJson?.status ?? {}) as Record<string, unknown>
  const meta = (rawJson?.metadata ?? {}) as Record<string, unknown>
  const labels = (meta.labels ?? podDescribe?.labels ?? {}) as Record<string, string>
  const annotations = (meta.annotations ?? podDescribe?.annotations ?? {}) as Record<string, string>
  const containers = useMemo(() => (
    (podDescribe?.containers ?? (spec.containers as any[]) ?? []) as any[]
  ), [podDescribe?.containers, spec.containers])
  const initContainers = useMemo(() => (
    (podDescribe?.init_containers ?? (spec.initContainers as any[]) ?? []) as any[]
  ), [podDescribe?.init_containers, spec.initContainers])
  const conditions = (podDescribe?.conditions ?? (status.conditions as any[]) ?? []) as any[]
  const events = (podDescribe?.events ?? []) as any[]

  const phase = podDescribe?.phase || podDescribe?.status || (status.phase as string) || '-'
  // the describe payload names it node_name (pods_format.go); `node` is kept for raw-JSON callers
  const node = podDescribe?.node_name || podDescribe?.node || (spec.nodeName as string) || '-'
  const podIP = podDescribe?.pod_ip || (status.podIP as string) || '-'
  const podIPs = (podDescribe?.pod_ips as string[] | undefined)
    ?? ((status.podIPs as Array<{ ip?: string }> | undefined)?.map((item) => item?.ip || '').filter(Boolean))
    ?? []
  const hostIP = (podDescribe?.host_ip as string | undefined) || (status.hostIP as string) || '-'
  const hostIPs = (podDescribe?.host_ips as string[] | undefined)
    ?? ((status.hostIPs as Array<{ ip?: string }> | undefined)?.map((item) => item?.ip || '').filter(Boolean))
    ?? []
  const serviceAccount = podDescribe?.service_account || (spec.serviceAccountName as string) || '-'
  const createdAt = podDescribe?.created_at || (meta.creationTimestamp as string)
  const startTime = (podDescribe?.start_time as string | undefined) || (status.startTime as string | undefined)
  const restartCount = podDescribe?.restart_count ?? containers.reduce((sum: number, c: any) => sum + (c.restart_count || c.restartCount || 0), 0)

  // Prometheus real-time container metrics
  const promPodMetrics = usePrometheusQueries(
    ['pod-detail', namespace, name],
    [
      { name: 'cpu', promql: `sum by(container)(rate(container_cpu_usage_seconds_total{namespace=${promString(namespace)},pod=${promString(name)},container!="",container!="POD"}[5m])) * 1000` },
      { name: 'memory', promql: `sum by(container)(container_memory_working_set_bytes{namespace=${promString(namespace)},pod=${promString(name)},container!="",container!="POD"})` },
    ],
    { enabled: !!name && !!namespace },
  )

  // undefined: no series for the container; null: a series whose value Prometheus answered as NaN or ±Inf
  const containerSample = (metric: 'cpu' | 'memory', containerName: string): number | null | undefined => {
    const resp = promPodMetrics.data[metric]
    if (!resp?.available || !resp.results?.length) return undefined
    return resp.results.find((r) => r.metric?.container === containerName)?.value
  }
  const getContainerCpuMillis = (containerName: string) => containerSample('cpu', containerName)
  const getContainerMemoryMB = (containerName: string): number | null | undefined => {
    const bytes = containerSample('memory', containerName)
    return bytes == null ? bytes : bytes / (1024 * 1024)
  }
  const qosClass = (podDescribe?.qos_class as string | undefined) || (status.qosClass as string | undefined)
  const priority = podDescribe?.priority ?? spec.priority
  const priorityClass = (podDescribe?.priority_class as string | undefined) || (spec.priorityClassName as string | undefined)
  const nominatedNode = (podDescribe?.nominated_node_name as string | undefined) || (status.nominatedNodeName as string | undefined)
  const restartPolicy = (podDescribe?.restart_policy as string | undefined) || (spec.restartPolicy as string | undefined)
  const preemptionPolicy = (podDescribe?.preemption_policy as string | undefined) || (spec.preemptionPolicy as string | undefined)
  const runtimeClassName = (podDescribe?.runtime_class_name as string | undefined) || (spec.runtimeClassName as string | undefined)
  const hostNetwork = podDescribe?.host_network ?? spec.hostNetwork
  const hostPID = podDescribe?.host_pid ?? spec.hostPID
  const hostIPC = podDescribe?.host_ipc ?? spec.hostIPC
  const nodeSelector = (podDescribe?.node_selector as Record<string, string> | undefined) || (spec.nodeSelector as Record<string, string> | undefined)
  const ownerRefs = (podDescribe?.owner_references as any[] | undefined) || (meta.ownerReferences as any[] | undefined) || []
  const podService = podServiceName({ name, labels, annotations, ownerReferences: ownerRefs })
  const tracesHref = fillTraceTemplate(traceTemplates(features)?.searchUrl, { service: podService, namespace, pod: name, cluster: currentCluster })
  const finalizers = (podDescribe?.finalizers as string[] | undefined) || (meta.finalizers as string[] | undefined) || []
  const readyPair = String(podDescribe?.ready || '').match(/^(\d+)\/(\d+)$/)
  // without the describe answer the containers are the spec's, which hold no ready or state: those are the object's
  // containerStatuses, so a pod that is 1/1 does not read 0/1 and Not ready
  const statusRows = (!podDescribe && Array.isArray(status.containerStatuses) ? status.containerStatuses : containers) as any[]
  const readyContainers = readyPair ? Number(readyPair[1]) || 0 : statusRows.filter((c: any) => c.ready).length
  const totalContainers = readyPair ? Number(readyPair[2]) || 0 : containers.length
  const waitingCount = statusRows.filter((c: any) => Boolean(c?.state?.waiting)).length
  const terminatedCount = statusRows.filter((c: any) => Boolean(c?.state?.terminated)).length
  const crashLoopCount = statusRows.filter((c: any) => c?.state?.waiting?.reason === 'CrashLoopBackOff').length
  const podStatus = podDrawerStatus(podDescribe, phase)
  const statusNotReady = runningNotReady({ status: podStatus, ready: `${readyContainers}/${totalContainers}` })
  const lastStates = useMemo(() => podLastStates(containers), [containers])

  const containerNames = useMemo(() => {
    if (containers.length > 0) return containers.map((c: any) => c.name)
    const cs = (status.containerStatuses as any[]) ?? []
    return cs.map((c: any) => c.name)
  }, [containers, status.containerStatuses])

  useEffect(() => {
    if (!logContainer && containerNames.length > 0) {
      setLogContainer(containerNames[0])
    }
  }, [logContainer, containerNames])

  useDismiss(isExecContainerOpen, execContainerRef, setIsExecContainerOpen)
  useDismiss(isExecShellOpen, execShellRef, setIsExecShellOpen)

  if (isLoading) return <p className="text-slate-400">{tr('common.loading', 'Loading...')}</p>
  // the Pods list's row holds no spec or status: without the describe answer the counts and tables would be 0 and None
  if (describeError && !podDescribe && !rawJson?.spec) return <DescribeFailure error={describeError} className="py-4" />

  return (
    <>
      <DescribeFailure error={podDescribe ? null : describeError} showingRow />
      <DescribeStale error={describeError} readAt={dataUpdatedAt} />
      {/* Summary Badges */}
      <div className="flex flex-wrap items-center gap-2">
        <SummaryBadge label="Phase" value={phase} color={phase === 'Running' ? 'green' : phase === 'Pending' ? 'amber' : phase === 'Failed' ? 'red' : 'default'} />
        <SummaryBadge label="Restarts" value={restartCount} color={restartCount > 5 ? 'amber' : 'default'} />
        <SummaryBadge label="Containers" value={containerNames.length} />
        {tracesHref && (
          <a
            href={tracesHref}
            target="_blank"
            rel="noopener noreferrer"
            data-testid="pod-traces-link"
            title={t('clusterView.logSearch.tracesTitle', 'Search the traces of {{service}} in a new tab', { service: podService })}
            className="ml-auto btn-row text-primary-400"
          >
            <Waypoints className="w-3.5 h-3.5" />
            {t('clusterView.logSearch.traces', 'Traces')}
          </a>
        )}
        {canExec && phase === 'Running' && containerNames.length > 0 && (
          <div className={`flex flex-wrap items-center gap-2 ${tracesHref ? '' : 'ml-auto'}`}>
            {/* Container 커스텀 드롭다운 */}
            <div className="relative" ref={execContainerRef}>
              <button
                onClick={() => { setIsExecContainerOpen(!isExecContainerOpen); setIsExecShellOpen(false) }}
                aria-expanded={isExecContainerOpen}
                className="h-8 max-w-full px-2.5 bg-slate-700 hover:bg-slate-600 text-ink rounded-lg border border-control focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-400 transition-colors flex items-center gap-1.5 min-w-[120px] justify-between"
              >
                <span className="text-xs font-medium truncate">{execSelectContainer || containerNames[0]}</span>
                <ChevronDown className={`w-3 h-3 text-slate-400 transition-transform motion-reduce:transition-none ${isExecContainerOpen ? 'rotate-180' : ''}`} />
              </button>
              {isExecContainerOpen && (
                <div className="absolute top-full left-0 mt-1 w-full bg-slate-700 border border-slate-600 rounded-lg shadow-xl z-50 max-h-[200px] overflow-y-auto">
                  {containerNames.map((n: string) => (
                    <button
                      key={n}
                      onClick={() => { setExecSelectContainer(n); setIsExecContainerOpen(false) }}
                      className="w-full px-2.5 py-1.5 text-left text-xs text-ink hover:bg-slate-600 transition-colors flex items-center gap-1.5 first:rounded-t-lg last:rounded-b-lg"
                    >
                      {(execSelectContainer || containerNames[0]) === n && <CheckCircle className="w-3 h-3 text-primary-400 shrink-0" />}
                      <span className={(execSelectContainer || containerNames[0]) === n ? 'font-medium' : ''}>{n}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
            {/* Shell 커스텀 드롭다운 */}
            <div className="relative" ref={execShellRef}>
              <button
                onClick={() => { setIsExecShellOpen(!isExecShellOpen); setIsExecContainerOpen(false) }}
                aria-expanded={isExecShellOpen}
                className="h-8 max-w-full px-2.5 bg-slate-700 hover:bg-slate-600 text-ink rounded-lg border border-control focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-400 transition-colors flex items-center gap-1.5 min-w-[90px] justify-between"
              >
                <span className="text-xs font-medium">{execCommand}</span>
                <ChevronDown className={`w-3 h-3 text-slate-400 transition-transform motion-reduce:transition-none ${isExecShellOpen ? 'rotate-180' : ''}`} />
              </button>
              {isExecShellOpen && (
                <div className="absolute top-full left-0 mt-1 w-full bg-slate-700 border border-slate-600 rounded-lg shadow-xl z-50">
                  {['/bin/sh', '/bin/bash', '/bin/ash', 'sh'].map((sh) => (
                    <button
                      key={sh}
                      onClick={() => { setExecCommand(sh); setIsExecShellOpen(false) }}
                      className="w-full px-2.5 py-1.5 text-left text-xs text-ink hover:bg-slate-600 transition-colors flex items-center gap-1.5 first:rounded-t-lg last:rounded-b-lg"
                    >
                      {execCommand === sh && <CheckCircle className="w-3 h-3 text-primary-400 shrink-0" />}
                      <span className={execCommand === sh ? 'font-medium' : ''}>{sh}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
            <button
              onClick={() => setExecTarget(execSelectContainer || containerNames[0])}
              className="btn-row"
            >
              <Terminal className="w-3.5 h-3.5" />
              Exec
            </button>
          </div>
        )}
      </div>

      {/* Top Summary */}
      <InfoSection title="Top">
        <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
          <div data-detail-card="" className="min-w-0 border-l border-hairline px-3 py-2">
            <div className="text-xs text-slate-400"><Tx>Status</Tx></div>
            <div className="mt-1 text-xs text-ink font-medium truncate" title={statusNotReady ? undefined : podStatus} data-testid="pod-drawer-status">
              {statusNotReady ? (
                <span className="badge badge-warning" title={t('pods.table.notReadyHint', { ready: `${readyContainers}/${totalContainers}`, defaultValue: 'Not ready ({{ready}})' })} data-testid="pod-drawer-status-not-ready">
                  {podStatus}
                </span>
              ) : (podStatus || '-')}
            </div>
          </div>
          <div data-detail-card="" className="min-w-0 border-l border-hairline px-3 py-2">
            <div className="text-xs text-slate-400"><Tx>Ready</Tx></div>
            <div className="mt-1 text-xs text-ink font-medium">{`${readyContainers}/${Math.max(totalContainers, 0)}`}</div>
          </div>
          <div data-detail-card="" className="min-w-0 border-l border-hairline px-3 py-2">
            <div className="text-xs text-slate-400"><Tx>Waiting</Tx></div>
            <div className="mt-1 text-xs text-ink font-medium">{waitingCount}</div>
          </div>
          <div data-detail-card="" className="min-w-0 border-l border-hairline px-3 py-2">
            <div className="text-xs text-slate-400"><Tx>CrashLoop</Tx></div>
            <div className={`mt-1 text-xs font-medium ${crashLoopCount > 0 ? 'text-red-300' : 'text-ink'}`}>{crashLoopCount}</div>
          </div>
          <div data-detail-card="" className="min-w-0 border-l border-hairline px-3 py-2">
            <div className="text-xs text-slate-400"><Tx>Terminated</Tx></div>
            <div className="mt-1 text-xs text-ink font-medium">{terminatedCount}</div>
          </div>
        </div>
      </InfoSection>

      {/* Basic Info */}
      <InfoSection title="Basic info">
        <div className="space-y-2">
          <InfoRow label="Phase" value={<StatusBadge status={phase} />} />
          <InfoRow label="Reason" value={String(podDescribe?.status_reason || '-')} />
          <InfoRow label="Message" value={String(podDescribe?.status_message || '-')} />
          <InfoRow label="Last state" value={podLastStateText(lastStates, { exitCode: (n) => dl('exit code {{n}}', { n }), time: fmtTs })} />
          <InfoRow label="Node" value={node && node !== '-' ? <ResourceLink kind="Node" name={node} /> : '-'} />
          <InfoRow label="Pod IP" value={podIP} field={{ apiVersion: 'v1', kind: 'Pod', path: 'status.podIP' }} />
          {podIPs.length > 0 && <InfoRow label="Pod IPs" value={podIPs.join(', ')} />}
          <InfoRow label="Host IP" value={hostIP} />
          {hostIPs.length > 0 && <InfoRow label="Host IPs" value={hostIPs.join(', ')} />}
          <InfoRow label="ServiceAccount" value={serviceAccount && serviceAccount !== '-' ? <ResourceLink kind="ServiceAccount" name={serviceAccount} namespace={namespace} /> : '-'} />
          <InfoRow label="Created" value={createdAt ? `${fmtTs(createdAt)} (${fmtRel(createdAt)})` : '-'} />
          {startTime && <InfoRow label="Start time" value={`${fmtTs(startTime)} (${fmtRel(startTime)})`} />}
          <InfoRow label="Restarts" value={String(restartCount)} />
          {qosClass && <InfoRow label="QoS class" value={qosClass} field={{ apiVersion: 'v1', kind: 'Pod', path: 'status.qosClass' }} />}
          {priority != null && <InfoRow label="Priority" value={String(priority)} />}
          {priorityClass && <InfoRow label="PriorityClass" value={<ResourceLink kind="PriorityClass" name={priorityClass} />} />}
          {nominatedNode && <InfoRow label="Nominated Node" value={nominatedNode} />}
          {podDescribe?.uid && <InfoRow label="UID" value={<span className="font-mono text-xs break-all">{podDescribe.uid}</span>} />}
        </div>
      </InfoSection>

      {/* Spec Details */}
      <InfoSection title="Spec">
        <div className="space-y-2">
          <InfoRow label="Restart policy" value={restartPolicy || '-'} field={{ apiVersion: 'v1', kind: 'Pod', path: 'spec.restartPolicy' }} />
          {runtimeClassName && <InfoRow label="RuntimeClass" value={runtimeClassName} field={{ apiVersion: 'v1', kind: 'Pod', path: 'spec.runtimeClassName' }} />}
          {preemptionPolicy && <InfoRow label="Preemption policy" value={preemptionPolicy} field={{ apiVersion: 'v1', kind: 'Pod', path: 'spec.preemptionPolicy' }} />}
          <InfoRow label="Host network" value={dl(hostNetwork ? 'Enabled' : 'Disabled')} field={{ apiVersion: 'v1', kind: 'Pod', path: 'spec.hostNetwork' }} />
          <InfoRow label="Host PID" value={dl(hostPID ? 'Enabled' : 'Disabled')} field={{ apiVersion: 'v1', kind: 'Pod', path: 'spec.hostPID' }} />
          <InfoRow label="Host IPC" value={dl(hostIPC ? 'Enabled' : 'Disabled')} field={{ apiVersion: 'v1', kind: 'Pod', path: 'spec.hostIPC' }} />
          {(() => {
            // imagePullSecrets — registry 인증용 Secret list. backend snake_case +
            // raw spec camelCase 둘 다 처리. ResourceLink 로 Secret detail 점프.
            const pullSecrets: string[] = (() => {
              const b = (podDescribe as any)?.image_pull_secrets
              if (Array.isArray(b)) return b
              const raw = (spec as any)?.imagePullSecrets
              if (Array.isArray(raw)) return raw.map((s: any) => s?.name).filter(Boolean)
              return []
            })()
            if (pullSecrets.length === 0) return null
            return (
              <InfoRow
                label="Image pull Secrets"
                value={
                  <div className="flex flex-wrap gap-2">
                    {pullSecrets.map((n: string) => (
                      <ResourceLink key={n} kind="Secret" name={n} namespace={namespace} />
                    ))}
                  </div>
                }
              />
            )
          })()}
        </div>
      </InfoSection>

      {/* Pod Security Context */}
      {(() => {
        const sc = spec.securityContext as any
        if (!sc) return null
        const rows: Array<[string, string]> = []
        if (sc.runAsUser != null) rows.push([tr('pod.secCtx.runAsUser', 'Run as user'), String(sc.runAsUser)])
        if (sc.runAsGroup != null) rows.push([tr('pod.secCtx.runAsGroup', 'Run as group'), String(sc.runAsGroup)])
        if (sc.fsGroup != null) rows.push([tr('pod.secCtx.fsGroup', 'FS group'), String(sc.fsGroup)])
        if (sc.runAsNonRoot != null) rows.push([tr('pod.secCtx.runAsNonRoot', 'Run as non-root'), String(sc.runAsNonRoot)])
        if (sc.fsGroupChangePolicy) rows.push([tr('pod.secCtx.fsGroupChangePolicy', 'FS group change policy'), sc.fsGroupChangePolicy])
        if (sc.seccompProfile?.type) rows.push([tr('pod.secCtx.seccompProfile', 'Seccomp profile'), sc.seccompProfile.type])
        if (Array.isArray(sc.supplementalGroups) && sc.supplementalGroups.length > 0)
          rows.push([tr('pod.secCtx.supplementalGroups', 'Supplemental groups'), sc.supplementalGroups.join(', ')])
        if (rows.length === 0) return null
        return (
          <InfoSection title={tr('pod.securityContext', 'Security context')}>
            <div className="space-y-2">
              {rows.map(([label, val]) => (
                <InfoRow key={label} label={label} value={val} />
              ))}
            </div>
          </InfoSection>
        )
      })()}

      {nodeSelector && Object.keys(nodeSelector).length > 0 && (
        <InfoSection title="Node selector">
          <KeyValueTags data={nodeSelector} />
        </InfoSection>
      )}

      {/* Prometheus Real-time Container Metrics */}
      <PrometheusSection available={promPodMetrics.available} failure={promPodMetrics.failure} title="Real-time resource usage">
        <div className="space-y-3">
          {containers.map((c: any) => {
            const cpuMillis = getContainerCpuMillis(c.name)
            const memMB = getContainerMemoryMB(c.name)
            if (cpuMillis === undefined && memMB === undefined) return null
            const cpuLimitStr = c.limits?.cpu || c.resources?.limits?.cpu
            const memLimitStr = c.limits?.memory || c.resources?.limits?.memory
            const cpuLimitMillis = cpuLimitStr ? (cpuLimitStr.endsWith('m') ? parseFloat(cpuLimitStr) : parseFloat(cpuLimitStr) * 1000) : null
            const memLimitMB = memLimitStr ? (memLimitStr.endsWith('Gi') ? parseFloat(memLimitStr) * 1024 : memLimitStr.endsWith('Mi') ? parseFloat(memLimitStr) : parseFloat(memLimitStr) / (1024 * 1024)) : null
            return (
              <div key={c.name} className="border-t border-hairline pt-3">
                <div className="text-xs font-medium text-slate-300 mb-2">{c.name}</div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {cpuMillis !== undefined && (
                    <MetricBar
                      label={`CPU ${cpuMillis === null ? '-' : `${cpuMillis.toFixed(0)}m`}${cpuLimitMillis ? ` / ${cpuLimitMillis}m` : ''}`}
                      value={cpuMillis === null ? null : cpuLimitMillis ? (cpuMillis / cpuLimitMillis) * 100 : Math.min(cpuMillis / 10, 100)}
                      max={100}
                      unit="%"
                    />
                  )}
                  {memMB !== undefined && (
                    <MetricBar
                      label={`${dl('Memory')} ${memMB === null ? '-' : `${memMB.toFixed(0)} MiB`}${memLimitMB ? ` / ${memLimitMB.toFixed(0)} MiB` : ''}`}
                      value={memMB === null ? null : memLimitMB ? (memMB / memLimitMB) * 100 : Math.min((memMB / 512) * 100, 100)}
                      max={100}
                      unit="%"
                    />
                  )}
                </div>
              </div>
            )
          })}
        </div>
      </PrometheusSection>

      {/* Container States */}
      <InfoSection title="Containers">
        {containers.length > 0 ? (
          <div className="space-y-2">
            {containers.map((c: any, i: number) => (
              <ContainerCard
                key={i}
                container={c}
                index={i}
                variant="container"
                namespace={namespace}
                onExec={setExecTarget}
                canExec={canExec}
                execTooltip={t('pods.exec.openExec', { defaultValue: 'Open terminal' })}
                onResize={(container, requests) => setResizeTarget({ container, requests })}
                canResize={canEditPod && !!features?.inPlaceResize?.enabled && !!features?.inPlaceResize?.serverSupports}
                resizeTooltip={t('pods.resize.title', { defaultValue: 'Adjust resources' })}
              />
            ))}
          </div>
        ) : <NoneText />}
      </InfoSection>

      {/* Tolerations */}
      {Array.isArray((podDescribe?.tolerations as any[]) ?? (spec.tolerations as any[])) &&
        ((podDescribe?.tolerations as any[]) ?? (spec.tolerations as any[])).length > 0 && (
        <InfoSection title="Tolerations">
          <div className="overflow-x-auto">
            <table className="w-full text-xs table-fixed min-w-[500px]">
              <thead className="text-slate-400"><tr><Th className="text-left py-1 w-[25%]">Key</Th><Th className="text-left py-1 w-[20%]">Operator</Th><Th className="text-left py-1 w-[20%]">Value</Th><Th className="text-left py-1 w-[20%]">Effect</Th><Th className="text-left py-1 w-[15%]">Seconds</Th></tr></thead>
              <tbody className="divide-y divide-slate-800">
                {(((podDescribe?.tolerations as any[]) ?? (spec.tolerations as any[])) as any[]).map((tol: any, i: number) => (
                  <tr key={i} className="text-slate-200">
                    <td className="py-1 pr-2 break-all">{tol.key || '*'}</td>
                    <td className="py-1 pr-2">{tol.operator || 'Equal'}</td>
                    <td className="py-1 pr-2">{tol.value || '-'}</td>
                    <td className="py-1 pr-2">{tol.effect || '-'}</td>
                    <td className="py-1 pr-2">{tol.tolerationSeconds ?? tol.toleration_seconds ?? '-'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </InfoSection>
      )}

      {/* Affinity */}
      {(() => {
        const affinity = spec.affinity as any
        if (!affinity) return null
        const renderNodeSelectorTerms = (terms: any[]) => {
          if (!Array.isArray(terms) || terms.length === 0) return null
          return terms.map((term: any, ti: number) => (
            <div key={ti} className="space-y-1">
              {Array.isArray(term.matchExpressions) && term.matchExpressions.map((expr: any, ei: number) => (
                <span key={ei} data-detail-chip="" className="inline-flex max-w-full break-all rounded-lg bg-slate-700/40 px-2 py-0.5 text-xs text-slate-100 font-mono mr-1 mb-1">
                  {expr.key} {expr.operator} {Array.isArray(expr.values) ? expr.values.join(', ') : ''}
                </span>
              ))}
              {Array.isArray(term.matchFields) && term.matchFields.map((field: any, fi: number) => (
                <span key={`f-${fi}`} data-detail-chip="" className="inline-flex max-w-full break-all rounded-lg bg-slate-700/40 px-2 py-0.5 text-xs text-slate-100 font-mono mr-1 mb-1">
                  {field.key} {field.operator} {Array.isArray(field.values) ? field.values.join(', ') : ''}
                </span>
              ))}
            </div>
          ))
        }
        const renderPodAffinityTerms = (terms: any[], prefix: string) => {
          if (!Array.isArray(terms) || terms.length === 0) return null
          return terms.map((term: any, ti: number) => {
            const t = term.podAffinityTerm || term
            const selectors = t.labelSelector?.matchExpressions || []
            const labels = t.labelSelector?.matchLabels ? Object.entries(t.labelSelector.matchLabels) : []
            return (
              <div key={`${prefix}-${ti}`} data-detail-card="" className="border-b border-hairline py-2 space-y-1 text-xs">
                {t.topologyKey && <div className="text-slate-400">topologyKey: <span className="text-slate-200 font-mono">{t.topologyKey}</span></div>}
                {Array.isArray(t.namespaces) && t.namespaces.length > 0 && (
                  <div className="text-slate-400">namespaces: <span className="text-slate-200 font-mono">{t.namespaces.join(', ')}</span></div>
                )}
                {labels.length > 0 && (
                  <div className="flex flex-wrap gap-1">
                    {labels.map(([k, v]) => (
                      <span key={`${k}`} data-detail-chip="" className="inline-flex max-w-full break-all rounded-lg bg-slate-700/40 px-2 py-0.5 text-xs text-slate-100 font-mono">
                        {k}={String(v)}
                      </span>
                    ))}
                  </div>
                )}
                {selectors.length > 0 && (
                  <div className="flex flex-wrap gap-1">
                    {selectors.map((expr: any, ei: number) => (
                      <span key={ei} data-detail-chip="" className="inline-flex max-w-full break-all rounded-lg bg-slate-700/40 px-2 py-0.5 text-xs text-slate-100 font-mono">
                        {expr.key} {expr.operator} {Array.isArray(expr.values) ? expr.values.join(', ') : ''}
                      </span>
                    ))}
                  </div>
                )}
                {term.weight != null && <div className="text-slate-400">weight: <span className="text-slate-200 font-mono">{term.weight}</span></div>}
              </div>
            )
          })
        }
        const sections: Array<{ title: string; content: React.ReactNode }> = []
        if (affinity.nodeAffinity) {
          const na = affinity.nodeAffinity
          const reqTerms = na.requiredDuringSchedulingIgnoredDuringExecution?.nodeSelectorTerms
          const prefTerms = na.preferredDuringSchedulingIgnoredDuringExecution
          if (reqTerms || prefTerms) {
            sections.push({
              title: tr('pod.affinity.nodeAffinity', 'Node affinity'),
              content: (
                <div className="space-y-2">
                  {reqTerms && (
                    <div>
                      <div className="text-xs text-slate-500 mb-1">{tr('pod.affinity.required', 'Required')}</div>
                      {renderNodeSelectorTerms(reqTerms)}
                    </div>
                  )}
                  {Array.isArray(prefTerms) && prefTerms.length > 0 && (
                    <div>
                      <div className="text-xs text-slate-500 mb-1">{tr('pod.affinity.preferred', 'Preferred')}</div>
                      {prefTerms.map((pref: any, pi: number) => (
                        <div key={pi} className="space-y-1">
                          <span className="text-slate-400 text-xs">weight={pref.weight}</span>
                          {renderNodeSelectorTerms(pref.preference ? [pref.preference] : [])}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ),
            })
          }
        }
        const renderPodAffinitySection = (aff: any, label: string) => {
          if (!aff) return
          const reqTerms = aff.requiredDuringSchedulingIgnoredDuringExecution
          const prefTerms = aff.preferredDuringSchedulingIgnoredDuringExecution
          if ((!reqTerms || reqTerms.length === 0) && (!prefTerms || prefTerms.length === 0)) return
          sections.push({
            title: label,
            content: (
              <div className="space-y-2">
                {Array.isArray(reqTerms) && reqTerms.length > 0 && (
                  <div>
                    <div className="text-xs text-slate-500 mb-1">{tr('pod.affinity.required', 'Required')}</div>
                    {renderPodAffinityTerms(reqTerms, 'req')}
                  </div>
                )}
                {Array.isArray(prefTerms) && prefTerms.length > 0 && (
                  <div>
                    <div className="text-xs text-slate-500 mb-1">{tr('pod.affinity.preferred', 'Preferred')}</div>
                    {renderPodAffinityTerms(prefTerms, 'pref')}
                  </div>
                )}
              </div>
            ),
          })
        }
        renderPodAffinitySection(affinity.podAffinity, tr('pod.affinity.podAffinity', 'Pod affinity'))
        renderPodAffinitySection(affinity.podAntiAffinity, tr('pod.affinity.podAntiAffinity', 'Pod anti-affinity'))
        if (sections.length === 0) return null
        return (
          <InfoSection title={tr('pod.affinityTitle', 'Affinity')}>
            <div className="space-y-3">
              {sections.map((s, i) => (
                <div key={i}>
                  <div className="text-xs text-slate-300 font-semibold mb-1">{s.title}</div>
                  {s.content}
                </div>
              ))}
            </div>
          </InfoSection>
        )
      })()}

      {/* Topology Spread Constraints */}
      {(() => {
        const constraints = spec.topologySpreadConstraints as any[]
        if (!Array.isArray(constraints) || constraints.length === 0) return null
        return (
          <InfoSection title={tr('pod.topologySpreadConstraints', 'Topology spread constraints')}>
            <div className="overflow-x-auto">
              <table className="w-full text-xs table-fixed min-w-[600px]">
                <thead className="text-slate-400">
                  <tr>
                    <th className="text-left py-1 w-[15%]">{tr('pod.tsc.maxSkew', 'Max skew')}</th>
                    <th className="text-left py-1 w-[25%]">{tr('pod.tsc.topologyKey', 'Topology key')}</th>
                    <th className="text-left py-1 w-[25%]">{tr('pod.tsc.whenUnsatisfiable', 'When unsatisfiable')}</th>
                    <th className="text-left py-1 w-[35%]">{tr('pod.tsc.labelSelector', 'Label selector')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800">
                  {constraints.map((c: any, i: number) => {
                    const labels = c.labelSelector?.matchLabels
                      ? Object.entries(c.labelSelector.matchLabels).map(([k, v]) => `${k}=${v}`).join(', ')
                      : '-'
                    return (
                      <tr key={i} className="text-slate-200">
                        <td className="py-1 pr-2 font-mono">{c.maxSkew ?? '-'}</td>
                        <td className="py-1 pr-2 font-mono break-all">{c.topologyKey || '-'}</td>
                        <td className="py-1 pr-2">{c.whenUnsatisfiable || '-'}</td>
                        <td className="py-1 pr-2 font-mono break-all">{labels}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </InfoSection>
        )
      })()}

      {/* Init Containers */}
      {initContainers.length > 0 && (
        <InfoSection title="Init containers">
          <div className="space-y-2">
            {initContainers.map((c: any, i: number) => (
              <ContainerCard
                key={`${c.name || 'init'}-${i}`}
                container={c}
                index={i}
                variant="init"
                namespace={namespace}
              />
            ))}
          </div>
        </InfoSection>
      )}

      {/* Conditions */}
      <InfoSection title="Conditions">
        <ConditionsTable conditions={conditions} />
      </InfoSection>

      {/* Volumes */}
      {Array.isArray((podDescribe?.volumes as any[]) ?? (spec.volumes as any[])) &&
        (((podDescribe?.volumes as any[]) ?? (spec.volumes as any[])) as any[]).length > 0 && (
        <InfoSection title={tr('pod.volumesTitle', 'Volumes')}>
          <div className="overflow-x-auto">
            <table className="w-full text-xs table-fixed min-w-[500px]">
              <thead className="text-slate-400">
                <tr>
                  <th className="text-left py-1 w-[30%]">{tr('pod.volumes.name', 'Name')}</th>
                  <th className="text-left py-1 w-[20%]">{tr('pod.volumes.type', 'Type')}</th>
                  <th className="text-left py-1 w-[50%]">{tr('pod.volumes.details', 'Details')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {(((podDescribe?.volumes as any[]) ?? (spec.volumes as any[])) as any[]).map((v: any, i: number) => {
                  const { type, detail } = getVolumeDetail(v)
                  // Backend (snake_case) / raw spec (camelCase) 양쪽에서 ConfigMap /
                  // Secret / PVC 이름 추출 → ResourceLink 로 점프 가능.
                  const cmName = v.configMap?.name ?? v.config_map
                  const secretName = v.secret?.secretName ?? v.secret
                  const pvcName = v.persistentVolumeClaim?.claimName ?? v.pvc
                  let detailNode: React.ReactNode = detail
                  if (type === 'ConfigMap' && cmName) {
                    detailNode = <ResourceLink kind="ConfigMap" name={cmName} namespace={namespace} />
                  } else if (type === 'Secret' && secretName) {
                    detailNode = <ResourceLink kind="Secret" name={secretName} namespace={namespace} />
                  } else if ((type === 'PVC' || type === 'PersistentVolumeClaim') && pvcName) {
                    detailNode = <ResourceLink kind="PersistentVolumeClaim" name={pvcName} namespace={namespace} />
                  }
                  return (
                    <tr key={i} className="text-slate-200">
                      <td className="py-1 pr-2 font-medium text-ink break-all">{v.name}</td>
                      <td className="py-1 pr-2 text-slate-400">{type}</td>
                      <td className="py-1 pr-2 font-mono break-all">{detailNode}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </InfoSection>
      )}

      <PolicyViolations kind="Pod" namespace={namespace} name={name} />
      <NetworkPolicies kind="Pod" namespace={namespace} name={name} />
      <NetworkFlows kind="Pod" namespace={namespace} name={name} />
      <NetworkDrops kind="Pod" namespace={namespace} name={name} />
      <TopTalkers kind="Pod" namespace={namespace} name={name} />

      {/* Labels & Annotations */}
      <InfoSection title="Labels">
        <KeyValueTags data={labels} />
      </InfoSection>
      {Object.keys(annotations).length > 0 && (
        <InfoSection title="Annotations">
          <KeyValueTags data={annotations} />
        </InfoSection>
      )}
      {(ownerRefs.length > 0 || finalizers.length > 0) && (
        <InfoSection title="Lifecycle">
          <div className="space-y-2">
            {ownerRefs.length > 0 && (
              <InfoRow
                label="Owner references"
                value={
                  <div className="text-xs text-slate-200 space-y-1">
                    {ownerRefs.map((ref: any, idx: number) => (
                      <div key={`${ref.kind || 'Owner'}-${ref.name || idx}`}>
                        <span className="font-medium">{ref.kind || '-'}</span>/
                        {ref.name ? <ResourceLink kind={ref.kind} name={ref.name} namespace={namespace} apiVersion={ref.api_version ?? ref.apiVersion} /> : '-'}
                        {ref.controller ? ` ${dl('(controller)')}` : ''}
                      </div>
                    ))}
                  </div>
                }
              />
            )}
            {finalizers.length > 0 && (
              <InfoRow label="Finalizers" value={<span className="font-mono text-xs break-all">{finalizers.join(', ')}</span>} />
            )}
          </div>
        </InfoSection>
      )}

      {/* Image Pull History — filters the standard events list to image-related
          reasons (Pulling/Pulled/Failed/BackOff) in the last hour, so operators
          can spot slow pulls / ErrImagePull / ImagePullBackOff without scanning
          the full event stream. Renders only when ≥1 matching event is present,
          independent of the Prometheus toggle. */}
      <PodImagePullHistory events={events} />

      {/* Events */}
      <EventsSection events={podDescribe?.events} error={podDescribe?.events_error} loading={isLoading} />

      {/* Logs Viewer */}
      <div ref={logSectionRef}>
      <InfoSection title="Logs">
        <div className="space-y-3">
          {logSources.length > 1 && <LogSourceToggle size="sm" value={logSource} onChange={setLogSource} sources={logSources} />}
          {showLogSearch ? (
            <LogSearchView
              size="sm"
              namespace={namespace}
              pod={name}
              container={logContainer}
              leading={
                <CustomDropdown
                  size="sm"
                  className="w-40"
                  testId="pod-logs-container"
                  value={logContainer}
                  onChange={setLogContainer}
                  options={containerNames.map((n: string) => ({ value: n, label: n }))}
                />
              }
            />
          ) : showLogFiles ? (
            <LogFilesView
              size="sm"
              namespace={namespace}
              pod={name}
              container={logContainer}
              leading={
                <CustomDropdown
                  size="sm"
                  className="w-40"
                  testId="pod-logs-container"
                  value={logContainer}
                  onChange={setLogContainer}
                  options={containerNames.map((n: string) => ({ value: n, label: n }))}
                />
              }
            />
          ) : (
          <>
          <div className="flex flex-wrap items-center gap-2">
            <CustomDropdown
              size="sm"
              className="w-40"
              testId="pod-logs-container"
              value={logContainer}
              onChange={setLogContainer}
              options={containerNames.map((n: string) => ({ value: n, label: n }))}
            />
            <CustomDropdown
              size="sm"
              className="min-w-28"
              testId="pod-logs-lines"
              value={String(logLines)}
              onChange={(v) => setLogLines(Number(v))}
              options={[50, 100, 500, 1000].map(n => ({ value: String(n), label: tr('clusterView.logs.linesCount', '{{count}} lines', { count: n }) }))}
            />
            <button
              onClick={() => { setShowLogs(true); refetchLogs() }}
              className="btn-row"
            >
              {logsFetching ? <RefreshCw className="w-3 h-3 animate-spin" /> : <Download className="w-3 h-3" />}
              {dl(showLogs ? 'Refresh' : 'Load logs')}
            </button>
          </div>
          {showLogs && (
            // in the Tab order, so the keys scroll it (the drawer's Tab cycle counts only what has a tabindex or is a control)
            <div ref={logRef} tabIndex={0} className="bg-slate-950 rounded-lg p-3 font-mono text-xs text-slate-300 max-h-[400px] overflow-auto whitespace-pre-wrap break-all focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary-400">
              {logsFetching ? dl('Loading...') : logsError ? null : logData || dl('(no logs)')}
              {/* a refused or failed read is not "no logs": its reason (a container not started, no permission) */}
              {!logsFetching && logsError && (
                <span role="alert" data-testid="pod-logs-error" className="text-red-400">
                  {t('common.logsReadFailed', { defaultValue: 'Could not read the logs: {{reason}}', reason: failureText(logsError) })}
                </span>
              )}
            </div>
          )}
          </>
          )}
        </div>
      </InfoSection>
      </div>

      {execTarget && (
        <ModalOverlay onClose={() => setExecTarget(null)} label={tr('pod.exec.windowLabel', 'Exec {{name}}', { name })}>
          <div
            className="bg-slate-800 border border-hairline rounded-xl w-full max-w-4xl h-[70vh] overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <PodExecTerminal
              podName={name}
              namespace={namespace}
              container={execTarget}
              command={execCommand}
              onClose={() => setExecTarget(null)}
            />
          </div>
        </ModalOverlay>
      )}
      {resizeTarget && (
        <ContainerResizeModal
          namespace={namespace}
          pod={name}
          container={resizeTarget.container}
          requests={resizeTarget.requests}
          onClose={() => setResizeTarget(null)}
        />
      )}
    </>
  )
}

// PodImagePullHistory — last-hour image-pull related events. Filters the
// describe-events list by reason ∈ {Pulling, Pulled, Failed, BackOff} where
// the message mentions "image" (covers ErrImagePull / ImagePullBackOff /
// Failed-to-pull). Section is hidden when there are no matches; it does NOT
// gate on Prometheus availability.
function PodImagePullHistory({ events }: { events: any[] }) {
  if (!Array.isArray(events) || events.length === 0) return null
  const PULL_REASONS = new Set(['Pulling', 'Pulled', 'Failed', 'BackOff'])
  const oneHourAgo = Date.now() - 60 * 60 * 1000

  const filtered = events
    .filter((e) => {
      const reason = String(e?.reason || '')
      if (!PULL_REASONS.has(reason)) return false
      // For Failed/BackOff, only count when the message references images so
      // we don't grab unrelated CrashLoopBackOff / Failed-mount events.
      const msg = String(e?.message || '').toLowerCase()
      if (reason === 'Failed' || reason === 'BackOff') {
        if (!msg.includes('image') && !msg.includes('pull')) return false
      }
      const tsStr = e?.last_timestamp || e?.lastTimestamp || e?.first_timestamp || e?.firstTimestamp
      const ts = tsStr ? Date.parse(tsStr) : NaN
      if (!Number.isFinite(ts)) return true // keep events without parseable ts
      return ts >= oneHourAgo
    })
    .sort((a, b) => {
      const ta = Date.parse(a?.last_timestamp || a?.lastTimestamp || a?.first_timestamp || a?.firstTimestamp || '') || 0
      const tb = Date.parse(b?.last_timestamp || b?.lastTimestamp || b?.first_timestamp || b?.firstTimestamp || '') || 0
      return tb - ta
    })

  if (filtered.length === 0) return null

  const reasonBadge = (reason: string) => {
    if (reason === 'Failed' || reason === 'BackOff') return 'badge-error'
    if (reason === 'Pulling') return 'badge-info'
    if (reason === 'Pulled') return 'badge-info'
    return 'badge-info'
  }

  return (
    <InfoSection title="Image pull history ({{n}}, last 1h)" titleValues={{ n: filtered.length }}>
      <div className="overflow-x-auto">
        <table className="w-full text-xs table-fixed min-w-[560px]">
          <thead className="text-slate-400">
            <tr>
              <Th className="text-left py-1 w-[14%]">Reason</Th>
              <Th className="text-left py-1 w-[16%]">When</Th>
              <Th className="text-left py-1 w-[10%]">Count</Th>
              <Th className="text-left py-1 w-[60%]">Message</Th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800">
            {filtered.map((e: any, i: number) => (
              <tr key={`${e.reason}-${i}`} className="text-slate-200">
                <td className="py-1 pr-2"><span className={`badge ${reasonBadge(String(e.reason || ''))}`}>{e.reason || '-'}</span></td>
                <td className="py-1 pr-2">{fmtRel(e.last_timestamp || e.lastTimestamp || e.first_timestamp || e.firstTimestamp)}</td>
                <td className="py-1 pr-2 font-mono">{e.count ?? 1}</td>
                <td className="py-1 pr-2 wrap-break-word whitespace-normal">{e.message || '-'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </InfoSection>
  )
}
