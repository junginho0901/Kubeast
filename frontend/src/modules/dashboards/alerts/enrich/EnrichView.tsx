import { ChevronDown, ChevronUp } from '@/components/ui/icons'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ExternalHttpLink } from '@/components/ExternalHttpLink'
import { ActionButton } from '@/components/ui/ActionButton'
import { Box } from '@/components/ui/Box'
import type { AlertPanelProps } from '@/modules/contract'
import '../../strings'
import type { EnrichKind, EnrichTarget } from './kinds'
import { recentEvents, restartedContainers, usageRows, type PodFact } from './facts'
import { alertPhrases, goneLine, stateLine, type StateLine } from './phrases'
import { EventsTable, JobPodsList, LogTail, NodeAllocation, PartNote, UsageBars, UsageTable } from './EnrichParts'
import type { EnrichReads, Part } from './useEnrich'

const P = 'dashboards.alertEnrich'

// What the alert window's context shows for the alerts it knows (crash loops, OOM kills, a node not ready, a failed Job,
// an image that cannot be pulled): what the alert means, what to do first, one line about the object now, its recent
// events, the log from before the last restart, its use against its requests and limits, and its node's allocation. All
// of it is worked out here from the reads' answers; no model is asked.
export default function EnrichView({ alert, kind, target, reads, onChooseContainer }: {
  alert: AlertPanelProps['alert']
  kind: EnrichKind
  target: EnrichTarget | null
  reads: EnrichReads
  onChooseContainer: (name: string) => void
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(true)
  const pod: PodFact | null = reads.pod.state === 'ok' ? reads.pod.data : null
  const containerLabel = target?.kind === 'pod' ? target.container : ''
  let line: StateLine | null = null
  if (kind === 'notReady' && reads.node.state === 'ok') line = stateLine({ kind, node: reads.node.data })
  else if (kind === 'jobFailed' && reads.job.state === 'ok') line = stateLine({ kind, job: reads.job.data })
  else if ((kind === 'crashLoop' || kind === 'oom' || kind === 'imagePull') && pod) line = stateLine({ kind, pod, containerLabel })
  const goneAbout = [reads.pod, reads.node, reads.job].some((p) => p.state === 'gone')
  if (!line && goneAbout && target) line = goneLine(target.kind, target.kind === 'pod' ? target.pod : target.kind === 'node' ? target.node : target.job)

  const phrases = alertPhrases((key, options) => t(key, { ...(options as Record<string, string>) }), kind, line)
  const runbook = alert.annotations.runbook_url
  const restarted = pod ? restartedContainers(pod).map((c) => c.name) : []
  const chosen = reads.logContainer
  const events = pod?.events ?? (reads.job.state === 'ok' ? reads.job.data.events : reads.nodeEvents.state === 'ok' ? asEvents(reads.nodeEvents) : [])
  const eventsTotal = pod ? pod.eventsTotal : reads.job.state === 'ok' ? reads.job.data.eventsTotal : reads.nodeEvents.state === 'ok' ? reads.nodeEvents.data.length : 0
  // why the Pod's or Job's describe holds no events: not read is not none
  const eventsError = pod ? pod.eventsError : reads.job.state === 'ok' ? reads.job.data.eventsError : ''
  const usage = pod && reads.usage.state === 'ok' && reads.usage.data ? usageRows(pod, reads.usage.data) : null
  const nodeFor = reads.node.state === 'ok' ? reads.node.data : null

  return (
    <Box padding="sm" className="space-y-3" data-testid="alert-enrich" data-kind={kind}>
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="text-label-title text-fg-neutral-muted">{t(`${P}.title`)}</h3>
          {reads.allowed && <p className="text-xs text-fg-neutral-subtle">{t(`${P}.note`)}</p>}
        </div>
        <ActionButton size="xsmall" className="shrink-0" aria-expanded={open} onClick={() => setOpen((v) => !v)} data-testid="enrich-fold"
          prefixIcon={open ? <ChevronUp aria-hidden className="h-3 w-3" /> : <ChevronDown aria-hidden className="h-3 w-3" />}>
          {t(`${P}.${open ? 'fold' : 'unfold'}`)}
        </ActionButton>
      </div>
      {phrases.state && <p className="text-sm font-medium text-fg-neutral" data-testid="enrich-state">{phrases.state}</p>}
      {open && <>
      <div className="grid gap-x-6 gap-y-2 text-xs md:grid-cols-2">
        <p className="text-fg-neutral" data-testid="enrich-meaning"><span className="font-semibold text-fg-neutral-muted">{t(`${P}.meaningTitle`)}: </span>{phrases.meaning}</p>
        <p className="text-fg-neutral" data-testid="enrich-action"><span className="font-semibold text-fg-neutral-muted">{t(`${P}.actionTitle`)}: </span>{phrases.action}</p>
      </div>
      {runbook && <p className="text-xs" data-testid="enrich-runbook"><ExternalHttpLink url={runbook}>{t(`${P}.runbook`)}</ExternalHttpLink></p>}
      {reads.otherCluster && <p className="text-xs text-fg-neutral-muted" data-testid="enrich-other-cluster">{t(`${P}.otherCluster`, { cluster: alert.cluster })}</p>}
      {!reads.allowed && !reads.otherCluster && target && <p className="text-xs text-fg-neutral-muted" data-testid="enrich-not-allowed">{t(`${P}.notAllowed`)}</p>}
      {reads.allowed && (
        <>
          <PartNote part={reads.pod} name="pod" />
          <PartNote part={reads.node} name="node" />
          <PartNote part={reads.job} name="job" />
          {pod || reads.job.state === 'ok' || reads.nodeEvents.state === 'ok' ? (
            <div>
              <h4 className="mb-1 text-label-title text-fg-neutral-muted">{t(`${P}.events`)}</h4>
              {eventsError ? <PartNote part={{ state: 'failed', reason: eventsError }} name="events" /> : <EventsTable events={events} total={eventsTotal} />}
            </div>
          ) : null}
          <PartNote part={reads.nodeEvents} name="nodeEvents" />
          {reads.logs.state === 'ok' && <LogTail text={reads.logs.data} containers={restarted} chosen={chosen} onChoose={onChooseContainer} />}
          <PartNote part={reads.logs} name="logs" />
          {usage && <div><h4 className="mb-1 text-label-title text-fg-neutral-muted">{t(`${P}.usage`)}</h4><UsageTable rows={usage} /><UsageBars rows={usage} graph={target?.kind === 'pod' ? { cluster: alert.cluster, namespace: target.namespace, pod: target.pod, startsAt: alert.starts_at, resolvedAt: alert.resolved_at } : undefined} /></div>}
          <PartNote part={reads.usage} name="usage" />
          {nodeFor && <NodeAllocation node={nodeFor} use={reads.nodeUsage.state === 'ok' ? reads.nodeUsage.data : null} />}
          <PartNote part={reads.nodeUsage} name="nodeUsage" />
          {reads.jobPods.state === 'ok' && <JobPodsList pods={reads.jobPods.data} />}
          <PartNote part={reads.jobPods} name="jobPods" />
        </>
      )}
      </>}
    </Box>
  )
}

function asEvents(part: Part<unknown[]>) {
  return part.state === 'ok' ? recentEvents(part.data) : []
}
