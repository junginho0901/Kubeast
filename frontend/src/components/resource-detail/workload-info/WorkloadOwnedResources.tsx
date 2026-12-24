import { useTranslation } from 'react-i18next'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import { openOnPress } from '@/components/openOnPress'
import { formatDuration, jobDurationSeconds } from '@/pages/workloads/jobs/jobHelpers'
import { workloadStatusLabel } from '@/utils/workloadStatus'
import { InfoSection, StatusBadge, Th, Tx, SectionEmpty } from '../DetailCommon'
import { fmtRel } from '../detailFormat'
import { usePagination } from '../usePagination'
import { ResourceLink } from '../ResourceLink'
import { podsCount } from '../useServerPods'
import { PodsReadNote } from '../PodsReadNote'
import type { OwnedResources } from './useOwnedWatchedResources'
import { ownedDisplayJobs } from './workloadLayer'
import { ownedDisplayPods } from './workloadPodsLayer'
import { Table, TableBody, TableHead } from '@/components/ui/Table'
import { getReplicaSetStatusColor } from '@/pages/workloads/replicasets/replicaSetHelpers'
import { getJobStatusColor } from '@/pages/workloads/jobs/jobHelpers'
import { statusBadgeTone as pvcTone } from '@/pages/storage/pvcs/pvcHelpers'
import { podStatusTone } from '@/pages/workloads/pods/podHelpers'

interface Props {
  namespace?: string
  owned: OwnedResources
  isCronJob: boolean
  isDaemonSet: boolean
  isDeployment: boolean
  isJob: boolean
  isReplicaSet: boolean
  isStatefulSet: boolean
  describe: any
  ownedJobs: any
  // the failure of the CronJob's own Jobs read (its window's to say), shown while no Job row is
  ownedJobsError?: unknown
}

export default function WorkloadOwnedResources({
  namespace,
  owned,
  isCronJob,
  isDaemonSet,
  isDeployment,
  isJob,
  isReplicaSet,
  isStatefulSet,
  describe,
  ownedJobs,
  ownedJobsError,
}: Props) {
  const { t } = useTranslation()
  const { open: openDetail } = useResourceDetail()
  const tr = (key: string, fallback: string, o?: Record<string, any>) => t(key, { defaultValue: fallback, ...o })

  const { replicaSets, rsUnread, rsError, jobsError, jobsAnswered, jobs: liveJobs, pvcsByPodName, rsEnabled, jobsEnabled, pvcsEnabled, podTable } = owned

  // The table's rows (whole and live, or the server's pages); describe.owned_pods until the first of them came.
  const tableRows = owned.podsEnabled && (podTable.whole !== undefined || podTable.page !== undefined)
  const describePods = tableRows ? [] : ownedDisplayPods(describe, { pods: [], podsEnabled: false, podsRefused: owned.podsRefused })
  const { items: pagedDescribePods, nav: describePodsNav } = usePagination(describePods as Array<any>, 10)
  const podRows: Array<any> = tableRows ? podTable.items : pagedDescribePods
  const podTotal = tableRows ? podTable.total : describePods.length
  // no pod was read at all (waiting, failed or refused) and the describe held none either: no count, and the reason
  const podsUnread = !tableRows && describePods.length === 0 && podTable.unread
  const showOwnedPods = (isDaemonSet || isReplicaSet || isStatefulSet || isJob) && (podTotal > 0 || podsUnread)
  const showDeploymentRS = isDeployment && rsEnabled
  // CronJob owned Jobs — prefer live hook result, fallback to prop (parent's
  // staleTime-only query) until first watch tick.
  const displayJobs = ownedDisplayJobs({ jobs: liveJobs, jobsEnabled }, ownedJobs)
  // the section stays while the Jobs read failed or was refused, with the reason, not gone as if there were none
  const jobsReadError = (jobsEnabled ? jobsError : undefined) ?? (displayJobs.length === 0 && !(jobsEnabled && jobsAnswered) ? ownedJobsError : undefined)
  const showOwnedJobs = isCronJob && (displayJobs.length > 0 || !!jobsReadError)

  // Pre-sort/pre-slice computed lists for pagination. Keeps existing display
  // semantics (RS sorted newest first; Owned Pods table).
  const sortedRs = [...(Array.isArray(replicaSets) ? replicaSets : [])]
    .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))
  const { items: pagedRs, nav: rsNav } = usePagination(sortedRs, 10)
  const { items: pagedOwnedJobs, nav: ownedJobsNav } = usePagination(displayJobs, 10)

  return (
    <>
      {showDeploymentRS && (
        <InfoSection title="Owned ReplicaSets ({{n}})" titleValues={{ n: podsCount({ unread: rsUnread, total: replicaSets.length }) }}>
          <PodsReadNote pods={{ unread: rsUnread, error: rsError }} list="Owned ReplicaSets" />
          {rsUnread ? null : replicaSets.length === 0 ? (
            <SectionEmpty><Tx>No replica sets owned by this deployment yet.</Tx></SectionEmpty>
          ) : (
            <div className="overflow-x-auto">
              <Table size="dense" fixed className="min-w-[600px]">
                <TableHead>
                  <tr>
                    <Th className="text-left py-2 w-[35%]">Name</Th>
                    <Th className="text-left py-2 w-[12%]">Replicas</Th>
                    <Th className="text-left py-2 w-[12%]">Ready</Th>
                    <Th className="text-left py-2 w-[12%]">Available</Th>
                    <Th className="text-left py-2 w-[15%]">Status</Th>
                    <Th className="text-left py-2 w-[14%]">Age</Th>
                  </tr>
                </TableHead>
                <TableBody>
                  {pagedRs.map((rs) => (
                    <tr key={`${rs.namespace}/${rs.name}`} className="text-fg-neutral">
                      <td className="py-2 pr-2"><ResourceLink kind="ReplicaSet" name={rs.name} namespace={rs.namespace} /></td>
                      <td className="py-2 pr-2 font-mono">{rs.replicas}</td>
                      <td className="py-2 pr-2 font-mono">{rs.ready_replicas}</td>
                      <td className="py-2 pr-2 font-mono">{rs.available_replicas}</td>
                      <td className="py-2 pr-2"><StatusBadge status={rs.status || '-'} tone={getReplicaSetStatusColor(rs.status)} label={workloadStatusLabel(tr, rs.status)} /></td>
                      <td className="py-2 pr-2 text-fg-neutral-muted">{fmtRel(rs.created_at)}</td>
                    </tr>
                  ))}
                </TableBody>
              </Table>
              {rsNav}
            </div>
          )}
        </InfoSection>
      )}

      {showOwnedPods && (
        <InfoSection title="Pods ({{n}})" titleValues={{ n: podsCount({ unread: podsUnread, total: podTotal }) }}>
          {tableRows && podTable.note}
          <PodsReadNote pods={{ unread: podsUnread, error: podTable.error }} list="Pods" />
          {podsUnread ? null : (
          <div className="overflow-x-auto">
            <Table size="dense" fixed className="min-w-[640px]">
              <TableHead>
                <tr>
                  <th className="text-left py-2 w-[27%]">{tr('pods.table.name', 'Name')}</th>
                  <th className="text-left py-2 w-[13%]">{tr('pods.table.status', 'Status')}</th>
                  <th className="text-left py-2 w-[7%]">{tr('pods.table.ready', 'Ready')}</th>
                  <th className="text-left py-2 w-[9%]">{tr('pods.table.restarts', 'Restarts')}</th>
                  <th className="text-left py-2 w-[24%]">{tr('pods.table.node', 'Node')}</th>
                  {pvcsEnabled && <Th className="text-left py-2 w-[20%]">PVC status</Th>}
                </tr>
              </TableHead>
              <TableBody>
                {podRows.map((pod: any) => {
                  const pvcEntries = pvcsEnabled ? (pvcsByPodName.get(pod.name) ?? []) : []
                  return (
                    <tr
                      key={`${pod.namespace || namespace}/${pod.name}`}
                      className="text-fg-neutral hover:bg-bg-layer-default/40 cursor-pointer"
                      {...openOnPress(() => openDetail({ kind: 'Pod', name: pod.name, namespace: pod.namespace || namespace || '' }))}
                    >
                      <td className="py-2 pr-2 font-mono">{pod.name}</td>
                      <td className="py-2 pr-2"><StatusBadge status={pod.status || pod.phase || '-'} tone={podStatusTone(pod)} /></td>
                      <td className="py-2 pr-2 font-mono">{pod.ready || '-'}</td>
                      <td className="py-2 pr-2 font-mono">{pod.restart_count ?? 0}</td>
                      <td className="py-2 pr-2 font-mono truncate" title={pod.node_name || undefined}>{pod.node_name || '-'}</td>
                      {pvcsEnabled && (
                        <td className="py-2 pr-2 text-xs">
                          {pvcEntries.length === 0 ? (
                            <span className="text-fg-neutral-subtle">-</span>
                          ) : (
                            <div className="flex flex-col gap-0.5">
                              {pvcEntries.map((entry) => (
                                <span key={entry.vct} className="font-mono truncate">
                                  <span className="text-fg-neutral-muted">{entry.vct}:</span>{' '}
                                  <StatusBadge status={entry.pvc?.status || 'Missing'} tone={pvcTone(entry.pvc?.status || 'Missing')} />
                                </span>
                              ))}
                            </div>
                          )}
                        </td>
                      )}
                    </tr>
                  )
                })}
              </TableBody>
            </Table>
            {tableRows ? podTable.nav : describePodsNav}
          </div>
          )}
        </InfoSection>
      )}

      {showOwnedJobs && (
        <InfoSection title={tr('cronjob.ownedJobs', 'Jobs')}>
          <PodsReadNote pods={{ unread: false, error: jobsReadError }} list="Jobs" />
          <div className="overflow-x-auto">
            <Table size="dense" fixed className="min-w-[500px]">
              <TableHead>
                <tr>
                  <th className="text-left py-2 w-[35%]">{tr('cronjob.jobName', 'Name')}</th>
                  <th className="text-left py-2 w-[15%]">{tr('cronjob.jobStatus', 'Status')}</th>
                  <th className="text-left py-2 w-[25%]">{tr('cronjob.jobStarted', 'Started')}</th>
                  <th className="text-left py-2 w-[25%]">{tr('cronjob.jobDuration', 'Duration')}</th>
                </tr>
              </TableHead>
              <TableBody>
                {pagedOwnedJobs.map((job: any) => (
                  <tr key={job.name} className="text-fg-neutral">
                    <td className="py-2 pr-2"><ResourceLink kind="Job" name={job.name} namespace={job.namespace || namespace} /></td>
                    <td className="py-2 pr-2"><StatusBadge status={job.status || '-'} tone={getJobStatusColor(job.status || '-')} /></td>
                    <td className="py-2 pr-2">{job.start_time ? fmtRel(job.start_time) : '-'}</td>
                    <td className="py-2 pr-2">{formatDuration(jobDurationSeconds(job))}</td>
                  </tr>
                ))}
              </TableBody>
            </Table>
            {ownedJobsNav}
          </div>
        </InfoSection>
      )}
    </>
  )
}
