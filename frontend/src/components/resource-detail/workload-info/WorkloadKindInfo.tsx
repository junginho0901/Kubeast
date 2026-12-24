import { useTranslation } from 'react-i18next'
import { Pause, Play, Zap } from '@/components/ui/icons'
import { ActionFailure } from '@/components/ActionFailure'
import { InfoSection, InfoRow, Th, Tx } from '../DetailCommon'
import { fmtRel, fmtTs } from '../detailFormat'
import { cronJobDrawerInfo, cronJobNextRunFields, nextRunTitle } from '@/pages/workloads/cronjobs/cronJobHelpers'
import { humanDuration } from '@/utils/time'
import { formatDuration, jobDrawerInfo, jobDurationSeconds } from '@/pages/workloads/jobs/jobHelpers'
import { Table, TableBody, TableHead } from '@/components/ui/Table'
import { ActionButton } from '@/components/ui/ActionButton'

interface Props {
  isJob: boolean
  isCronJob: boolean
  describe: any
  spec: Record<string, unknown>
  status: Record<string, unknown>
  canSuspend: boolean
  canTrigger: boolean
  suspendMut: { isPending: boolean; mutate: (suspend: boolean) => void; error?: unknown }
  setTriggerDialogOpen: (open: boolean) => void
  ownedJobs?: Array<any>
}

export default function WorkloadKindInfo({
  isJob,
  isCronJob,
  describe,
  spec,
  status,
  canSuspend,
  canTrigger,
  suspendMut,
  setTriggerDialogOpen,
  ownedJobs,
}: Props) {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, o?: Record<string, any>) => t(key, { defaultValue: fallback, ...o })

  if (!isJob && !isCronJob) return null

  const job = isJob ? jobDrawerInfo(describe, spec, status) : null
  const cronJob = isCronJob ? cronJobDrawerInfo(describe, spec, status) : null

  return (
    <>
      {job && (
        <InfoSection title="Job info">
          <div className="space-y-2">
            <InfoRow label="Completions" value={job.completions} />
            <InfoRow label="Parallelism" value={job.parallelism} />
            <InfoRow label="Active" value={job.active} />
            <InfoRow label="Succeeded" value={job.succeeded} />
            <InfoRow label="Failed" value={job.failed} />
            {job.status && <InfoRow label="Status" value={job.status} />}
            {job.start_time && <InfoRow label="Start time" value={`${fmtTs(job.start_time)} (${fmtRel(job.start_time)})`} />}
            {job.completion_time && <InfoRow label="Completion time" value={`${fmtTs(job.completion_time)} (${fmtRel(job.completion_time)})`} />}
            {job.duration && <InfoRow label="Duration" value={job.duration} />}
            {job.backoff_limit && <InfoRow label="Backoff limit" value={job.backoff_limit} />}
            {job.active_deadline && <InfoRow label="Active deadline" value={job.active_deadline} />}
            {job.ttl_after_finished && <InfoRow label="TTL after finished" value={job.ttl_after_finished} />}
            {job.completion_mode && <InfoRow label="Completion mode" value={job.completion_mode} />}
            {job.suspend && <InfoRow label="Suspend" value={job.suspend} />}
            {job.manual_selector && <InfoRow label="Manual selector" value={job.manual_selector} />}
          </div>
        </InfoSection>
      )}

      {cronJob && (
        <InfoSection
          title="CronJob info"
          actions={(canSuspend || canTrigger) ? (
            <div className="flex flex-wrap gap-2">
              {canSuspend && (
                <ActionButton
                  onClick={() => suspendMut.mutate(!(describe?.suspend ?? spec.suspend))}
                  disabled={suspendMut.isPending}
                  loading={suspendMut.isPending}
                  size="xsmall"
                >
                  {(describe?.suspend ?? spec.suspend) ? <Play className="w-3 h-3" /> : <Pause className="w-3 h-3" />}
                  {(describe?.suspend ?? spec.suspend) ? tr('cronjob.resume', 'Resume') : tr('cronjob.suspend', 'Suspend')}
                </ActionButton>
              )}
              {canTrigger && (
                <ActionButton
                  data-testid="cronjob-run-now"
                  onClick={() => setTriggerDialogOpen(true)}
                  size="xsmall"
                >
                  <Zap className="w-3 h-3" />
                  {tr('cronjob.runNow', 'Run now')}
                </ActionButton>
              )}
            </div>
          ) : undefined}
        >
          <div className="space-y-2">
            <ActionFailure error={suspendMut.error} action="change" testId="cronjob-suspend-error" />
            <InfoRow label="Schedule" value={cronJob.schedule} />
            <InfoRow label="Suspend" value={cronJob.suspend} />
            <InfoRow label="Concurrency policy" value={cronJob.concurrency_policy} />
            {cronJob.starting_deadline && <InfoRow label="Starting deadline" value={cronJob.starting_deadline} />}
            {cronJob.successful_jobs_history && <InfoRow label="Successful Jobs history" value={cronJob.successful_jobs_history} />}
            {cronJob.failed_jobs_history && <InfoRow label="Failed Jobs history" value={cronJob.failed_jobs_history} />}
            <InfoRow
              label="Time zone"
              value={cronJob.time_zone ?? tr('cronjobs.controllerZone', "the controller's time zone (not set; computed in this browser's zone)")}
            />
            <InfoRow
              label="Next run"
              value={cronJob.next_run
                ? <span title={nextRunTitle(cronJobNextRunFields(describe, spec, status), tr)}>{`${fmtTs(cronJob.next_run)} (${humanDuration((new Date(cronJob.next_run).getTime() - Date.now()) / 1000)})`}</span>
                : '-'}
            />
            <InfoRow label="Active Jobs" value={cronJob.active_jobs} />
            {cronJob.last_schedule && <InfoRow label="Last schedule" value={fmtTs(cronJob.last_schedule)} />}
            {cronJob.last_successful && <InfoRow label="Last successful" value={fmtTs(cronJob.last_successful)} />}
          </div>

          {Array.isArray(ownedJobs) && ownedJobs.length > 0 && (() => {
            const sorted = [...ownedJobs]
              .filter((j: any) => j?.start_time)
              .sort((a: any, b: any) => String(b.start_time).localeCompare(String(a.start_time)))
              .slice(0, 3)
            if (sorted.length === 0) return null
            return (
              <div className="mt-3">
                <p className="text-xs font-medium text-fg-neutral-muted mb-1"><Tx text="Recent runs (last {{n}})" values={{ n: sorted.length }} /></p>
                <div className="overflow-x-auto">
                  <Table size="dense">
                    <TableHead>
                      <tr>
                        <Th className="text-left py-1">Job</Th>
                        <Th className="text-left py-1">Status</Th>
                        <Th className="text-left py-1">Started</Th>
                        <Th className="text-left py-1">Duration</Th>
                      </tr>
                    </TableHead>
                    <TableBody>
                      {sorted.map((j: any) => (
                        <tr key={j.name} className="text-fg-neutral">
                          <td className="py-1 pr-2 font-mono">{j.name}</td>
                          <td className="py-1 pr-2">{j.status || '-'}</td>
                          <td className="py-1 pr-2 text-fg-neutral-muted">{fmtRel(j.start_time)}</td>
                          <td className="py-1 pr-2">{formatDuration(jobDurationSeconds(j))}</td>
                        </tr>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </div>
            )
          })()}
        </InfoSection>
      )}
    </>
  )
}
