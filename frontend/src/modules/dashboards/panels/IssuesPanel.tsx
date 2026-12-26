import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { Badge } from '@/components/ui/Badge'
import type { Tone } from '@/components/ui/badgeTone'
import { LinkButton } from '@/components/ui/LinkButton'
import { ActionButton } from '@/components/ui/ActionButton'
import { useCluster } from '@/contexts/ClusterContext'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import { formatAge } from '@/utils/time'
import type { PanelProps } from './common'
import { putValues } from '../variables'
import { readIssues } from './consoleReads'
import { ISSUES_EVERY_MS, issuesOptions, type SelfShown } from './listKinds'
import { issueDetail, issueOpens, issuesRows, issuesTold } from './issuesList'
import { SelfNote } from './selfRead'
import { listEvery, readState, useTell } from './selfState'

const TONE: Record<string, Tone> = { critical: 'critical', warning: 'warning', info: 'neutral' }

// A checks list panel: the console's issue check of the panel's cluster (failing pods, workloads below their replicas,
// unhealthy nodes, unbound claims, Warning events), the worst first, at most maxItems. One read of /cluster/issues as the
// signed-in person — the rows the `issues` AI tool answers, so the panel and the chat say the same — asked while the
// panel is near the screen and the tab shown, every ISSUES_EVERY_MS, and panels with the same options share it.
export default function IssuesPanel({ panel, cluster, active = false, live, writeText, onSelf }: PanelProps) {
  const { t } = useTranslation()
  const opts = issuesOptions(panel)
  // the namespace may be a dashboard variable: it is written before the read, and one that stays unresolved is not sent
  const written = writeText ? writeText(opts.namespace) : { text: opts.namespace, values: [] }
  const namespace = putValues(written.text, written.values).trim()
  const unresolved = namespace.includes('$')
  const read = useQuery({
    queryKey: ['dashboards', 'issues', cluster ?? '', namespace],
    queryFn: ({ signal }) => readIssues(cluster ?? '', namespace, signal),
    enabled: active && !!cluster && !unresolved,
    refetchInterval: listEvery(ISSUES_EVERY_MS, live),
    retry: false,
    staleTime: ISSUES_EVERY_MS / 2,
  })
  const shown = read.data ? issuesRows(read.data.issues, opts) : undefined
  const state: SelfShown = readState({ active, loading: read.isLoading, error: read.error, items: shown?.rows.length })
  useTell(onSelf, issuesTold(state, read.data?.issues, shown?.rows))
  const { currentCluster } = useCluster()
  const { open } = useResourceDetail()

  if (unresolved) return <SelfNote tone="quiet" text={t('dashboards.lists.graph.namespaceUnset', { namespace })} testId="issues-namespace-unset" />
  if (read.error) {
    const refused = state.state === 'refused'
    return (
      <SelfNote tone={state.state === 'limited' ? 'quiet' : 'failed'} text={refused ? t('dashboards.lists.refused', { reason: state.reason }) : t('dashboards.lists.failed', { reason: state.reason })} testId="issues-error">
        {!refused && <ActionButton size="xsmall" onClick={() => void read.refetch()} data-testid="issues-retry">{t('dashboards.issue.retry')}</ActionButton>}
      </SelfNote>
    )
  }
  if (!shown) return <p className="text-xs text-fg-neutral-muted" data-testid="panel-waiting">{active ? t('dashboards.panel.loading') : ''}</p>
  const readAt = read.data?.generated_at
    ? <span data-testid="issues-read-at"> {t('dashboards.lists.issues.readAt', { time: new Date(read.data.generated_at).toLocaleTimeString() })}</span>
    : null
  if (shown.rows.length === 0) {
    return (
      <div>
        <SelfNote tone="quiet" text={panel.fieldDefaults?.noValue || t('dashboards.lists.issues.none')} testId="issues-none" />
        <p className="pt-1 text-t1 text-fg-neutral-muted">{readAt}</p>
      </div>
    )
  }
  // the drawer reads the cluster selected in the console: a panel of another cluster lists rows and opens none
  const opens = !!cluster && cluster === currentCluster
  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="issues-panel">
      <ul className="min-h-0 flex-1 divide-y divide-stroke-neutral-muted overflow-auto text-xs">
        {shown.rows.map((i) => (
          <li key={i.id} className="grid min-h-8 grid-cols-[4.5rem_minmax(0,1fr)_auto] items-center gap-2 px-1 py-1" data-testid="issues-row" data-severity={i.severity} data-kind={i.kind}>
            <Badge tone={TONE[i.severity] ?? 'neutral'} className="justify-self-start">{t(`dashboards.lists.issues.severity.${i.severity}`)}</Badge>
            <span className="min-w-0 truncate text-fg-neutral" title={issueDetail(i)}>
              {opens && issueOpens(i)
                ? <LinkButton data-testid="issues-open" onClick={() => open({ kind: i.kind, name: i.name, namespace: i.namespace, apiVersion: i.api_version })}>{i.kind}/{i.name}</LinkButton>
                : <span>{i.kind}/{i.name}</span>}
              {i.namespace && <span className="text-fg-neutral-muted"> ({i.namespace})</span>}
              <span className="text-fg-neutral-muted"> · {issueDetail(i)}</span>
            </span>
            <span className="text-fg-neutral-muted">{i.last_seen ? formatAge(Date.parse(i.last_seen)) : ''}</span>
          </li>
        ))}
      </ul>
      <p className="shrink-0 pt-1 text-t1 text-fg-neutral-muted" data-testid="issues-source">
        {t('dashboards.lists.issues.source')}
        {readAt}
        {shown.total > shown.rows.length && <span data-testid="issues-more"> {t('dashboards.lists.issues.more', { shown: shown.rows.length, total: shown.total })}</span>}
      </p>
    </div>
  )
}
