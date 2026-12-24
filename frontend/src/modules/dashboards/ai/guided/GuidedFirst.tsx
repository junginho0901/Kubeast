import { useTranslation } from 'react-i18next'

import '../../strings'
import { enrichKindOf, enrichTarget } from '../../alerts/enrich/kinds'
import { alertPhrases, goneLine, stateLine, type StateLine } from '../../alerts/enrich/phrases'
import { useEnrichReads } from '../../alerts/enrich/useEnrich'
import type { Playbook } from './playbooks'

// The first step of every row: the alert window's own words (what it means, what to do first, one line of the object's
// state) from the same reads the window's context panel makes, under the same keys, so with that panel open and the reads
// less than two minutes old this step reads nothing more. It is drawn only after the person pressed it, so opening the
// window starts none of these reads from here. An alert the window has no words for gets the symptom's fixed lines.
export default function GuidedFirst({ playbook, alertname, labels }: { playbook: Playbook; alertname: string; labels: Record<string, string> }) {
  const { t } = useTranslation()
  const kind = enrichKindOf(alertname)
  const target = kind ? enrichTarget(kind, labels) : null
  const reads = useEnrichReads(kind ?? 'crashLoop', kind ? target : null, '')
  if (!kind) {
    return (
      <div className="space-y-1 text-xs text-fg-neutral" data-testid="guided-first">
        <p data-testid="guided-first-meaning">{t(`dashboards.guided.intro.${playbook}.meaning`)}</p>
        <p data-testid="guided-first-action">{t(`dashboards.guided.intro.${playbook}.action`)}</p>
      </div>
    )
  }
  const pod = reads.pod.state === 'ok' ? reads.pod.data : null
  const label = target?.kind === 'pod' ? target.container : ''
  let line: StateLine | null = null
  if (kind === 'notReady' && reads.node.state === 'ok') line = stateLine({ kind, node: reads.node.data })
  else if (kind === 'jobFailed' && reads.job.state === 'ok') line = stateLine({ kind, job: reads.job.data })
  else if ((kind === 'crashLoop' || kind === 'oom' || kind === 'imagePull') && pod) line = stateLine({ kind, pod, containerLabel: label })
  if (!line && target && [reads.pod, reads.node, reads.job].some((p) => p.state === 'gone')) {
    line = goneLine(target.kind, target.kind === 'pod' ? target.pod : target.kind === 'node' ? target.node : target.job)
  }
  const phrases = alertPhrases((key, options) => t(key, { ...(options as Record<string, string>) }), kind, line)
  return (
    <div className="space-y-1 text-xs text-fg-neutral" data-testid="guided-first">
      {phrases.state && <p className="font-medium text-fg-neutral" data-testid="guided-first-state">{phrases.state}</p>}
      <p data-testid="guided-first-meaning">{phrases.meaning}</p>
      <p data-testid="guided-first-action">{phrases.action}</p>
    </div>
  )
}
