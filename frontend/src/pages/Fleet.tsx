import { useState, type MouseEvent } from 'react'
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { RefreshCw } from '@/components/ui/icons'

import { api } from '@/services/api'
import { useClusterList } from '@/hooks/useAccessibleClusterSelection'
import { useCluster } from '@/contexts/ClusterContext'
import { useClusterFeatures } from '@/hooks/usePrometheusQuery'
import { useAIContext } from '@/hooks/useAIContext'
import { ActionButton } from '@/components/ui/ActionButton'
import { Callout } from '@/components/ui/Callout'
import { Card } from '@/components/ui/Card'
import { LinkButton } from '@/components/ui/LinkButton'
import { PageHead } from '@/components/ui/PageHead'
import { Table, TableBody, TableHead, Th } from '@/components/ui/Table'
import { INBOX_CLUSTERS_MAX, inboxClusterIds, inboxState } from '@/utils/alertInbox'
import { healthDotClass } from '@/utils/clusterHealth'
import { failureText } from '@/utils/failureText'
import { failureFields } from '@/utils/aiContext/readFailure'
import { clusterNodeQueries } from '@/utils/nodeMetrics'
import { alertsCell, countCell, failureState, percentCell, type Cell } from './fleet/cells'

// Fleet: one line per cluster the person reaches. Each cell is its own read of its own cluster, so a cluster that does
// not answer holds up no other line. Read when the screen opens or Refresh is pressed, never on a timer.

const queries = clusterNodeQueries()
const once = { staleTime: 30_000, refetchOnWindowFocus: false, refetchOnReconnect: false, retry: false } as const

export default function Fleet() {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, opts?: Record<string, unknown>) => t(key, { defaultValue: fallback, ...opts })
  const queryClient = useQueryClient()
  const list = useClusterList()
  const clusters = list.data ?? []
  const [pressed, setPressed] = useState(false)
  const features = useClusterFeatures()
  const { currentCluster, setCurrentCluster } = useCluster()
  const alertsOn = inboxState(features.data, features.isPlaceholderData) === 'on'
  const asked = inboxClusterIds(clusters.map((c) => c.id), currentCluster)

  const counts = useQueries({ queries: clusters.map((c) => ({ ...once, queryKey: ['fleet', 'counts', c.id], queryFn: () => api.getClusterCounts(c.id) })) })
  // after its counts, so one request at a time waits on a cluster that does not answer and holds a browser connection;
  // asked when the counts failed too, an external store answering without the API server
  const cpu = useQueries({ queries: clusters.map((c, i) => ({ ...once, enabled: !counts[i].isPending, queryKey: ['fleet', 'cpu', c.id], queryFn: () => api.prometheusQuery(queries.cpu, c.id) })) })
  const memory = useQueries({ queries: clusters.map((c, i) => ({ ...once, enabled: !counts[i].isPending, queryKey: ['fleet', 'memory', c.id], queryFn: () => api.prometheusQuery(queries.memory, c.id) })) })
  const alerts = useQuery({
    ...once,
    queryKey: ['fleet', 'alerts', asked],
    queryFn: () => api.listAlertInbox({ clusters: asked, limit: 1 }),
    enabled: alertsOn && asked.length > 0,
  })

  const rows = clusters.map((c, i) => ({
    cluster: c,
    version: counts[i].data?.cluster_version || '-',
    nodes: countCell(counts[i], 'nodes'),
    pods: countCell(counts[i], 'pods'),
    cpu: percentCell(cpu[i]),
    memory: percentCell(memory[i]),
    alerts: alertsCell(alerts, c.id, asked.includes(c.id)),
    // the count is of what Kubeast was sent: for a cluster that does not answer, what it sent last
    alertsNote: counts[i].error && failureState(counts[i].error) === 'unreachable'
      ? tr('fleet.alertsLast', 'From the alerts received before it stopped answering')
      : undefined,
  }))

  const words: Record<string, string> = {
    forbidden: tr('fleet.forbidden', 'Permission needed'),
    unreachable: tr('fleet.unreachable', 'Unreachable'),
    rateLimited: tr('fleet.rateLimited', 'Rate limited'),
    noAnswer: tr('fleet.noAnswer', 'No answer'),
    failed: tr('fleet.failed', 'Could not read'),
    notCounted: tr('fleet.notCounted', 'Not counted'),
    notRead: tr('fleet.notRead', 'Not read'),
    loading: tr('fleet.loading', 'Loading…'),
    none: '-',
  }
  const said = (cell: Cell) => ('text' in cell ? `${cell.partial ? '≥' : ''}${cell.estimated ? '≈' : ''}${cell.text}` : words[cell.state])
  const noteOf = (cell: Cell) => {
    if ('text' in cell && cell.partial) return tr('fleet.partial', 'At least this many: some of your namespaces could not be listed')
    if ('text' in cell) return cell.estimated ? tr('fleet.estimated', 'About this many') : undefined
    return cell.state === 'notRead' ? tr('fleet.notReadNote', 'Alert counts are read for {{shown}} clusters at once.', { shown: INBOX_CLUSTERS_MAX }) : undefined
  }
  const draw = (cell: Cell, testId: string, note?: string) => (
    <td className="py-3 px-4 text-right text-xs whitespace-nowrap" data-testid={testId}>
      <span
        className={'text' in cell ? 'text-fg-neutral' : 'text-fg-neutral-muted'}
        title={note && 'text' in cell ? note : noteOf(cell)}
      >
        {said(cell)}
      </span>
    </td>
  )

  const listUnread = list.isError ? failureText(list.error) : ''
  useAIContext(list.data ? {
    summary: `fleet: ${rows.length} clusters`,
    data: {
      clusters: rows.map((r) => ({
        cluster: r.cluster.id, health: r.cluster.health_status, version: r.version, nodes: said(r.nodes), pods: said(r.pods),
        cpu: said(r.cpu), memory: said(r.memory), firing_alerts: alertsOn ? said(r.alerts) : undefined,
      })),
      ...(list.isError ? failureFields('refresh', list.error) : {}),
    },
  } : list.isError ? {
    summary: `fleet: the cluster list could not be read: ${listUnread}`,
    data: failureFields('', list.error),
  } : null, [list.data, listUnread, rows.map((r) => [said(r.nodes), said(r.pods), said(r.cpu), said(r.memory), said(r.alerts)].join()).join(';'), alertsOn])

  // the picker's own path (stored, audited), then the link goes to the cluster's overview; a click that opens another
  // tab or window leaves this one where it is, the address carrying the cluster there
  const choose = (id: string) => (e: MouseEvent) => {
    if (e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) setCurrentCluster(id)
  }

  const refresh = () => {
    setPressed(true)
    void Promise.all([list.refetch(), queryClient.invalidateQueries({ queryKey: ['fleet'] })]).finally(() => setPressed(false))
  }

  return (
    <div className="flex flex-col gap-4">
      <PageHead
        className="items-start shrink-0"
        title="Fleet"
        description={tr('fleet.subtitle', 'Every cluster you can reach, one line each. Read when you open the screen or press Refresh.')}
        actions={
          <ActionButton hcPrimary loading={pressed} prefixIcon={<RefreshCw className="w-4 h-4" />} onClick={refresh}>
            {tr('fleet.refresh', 'Refresh')}
          </ActionButton>
        }
      />
      {list.isError && (
        <Callout tone="critical">{tr('fleet.unreadable', 'Could not read the cluster list: {{reason}}', { reason: failureText(list.error) })}</Callout>
      )}
      <Card>
        <div className="overflow-x-auto">
          <Table fixed minWidth={900} data-testid="fleet-table">
            <TableHead>
              <tr>
                <Th>{tr('fleet.col.cluster', 'Cluster')}</Th>
                <Th width={130}>{tr('fleet.col.health', 'Health')}</Th>
                <Th width={130}>{tr('fleet.col.version', 'Version')}</Th>
                <Th align="right" width={100}>{tr('fleet.col.nodes', 'Nodes')}</Th>
                <Th align="right" width={100}>{tr('fleet.col.pods', 'Pods')}</Th>
                <Th align="right" width={110}>{tr('fleet.col.cpu', 'CPU')}</Th>
                <Th align="right" width={110}>{tr('fleet.col.memory', 'Memory')}</Th>
                {alertsOn && (
                  <Th align="right" width={120} title={tr('fleet.col.alertsNote', 'Firing among the alerts Kubeast received. 0 also for a cluster that sends none to Kubeast, or one down so long that its alerts went to Status unknown.')}>
                    {tr('fleet.col.alerts', 'Firing alerts')}
                  </Th>
                )}
              </tr>
            </TableHead>
            <TableBody>
              {rows.map((r) => (
                <tr key={r.cluster.id} className="text-fg-neutral" data-testid={`fleet-row-${r.cluster.id}`}>
                  <td className="py-3 px-4 font-medium truncate" title={r.cluster.display_name || r.cluster.id}>
                    <LinkButton to={{ pathname: '/', search: `?cluster=${encodeURIComponent(r.cluster.id)}` }} onClick={choose(r.cluster.id)} data-testid="fleet-cluster">
                      {r.cluster.display_name || r.cluster.id}
                    </LinkButton>
                  </td>
                  <td className="py-3 px-4 text-xs">
                    <span className="inline-flex items-center gap-1.5">
                      <span className={`h-2 w-2 rounded-full ${healthDotClass(r.cluster.health_status)}`} aria-hidden="true" />
                      {r.cluster.health_status ? tr(`cluster.admin.healthValue.${r.cluster.health_status}`, r.cluster.health_status) : '-'}
                    </span>
                  </td>
                  <td className="py-3 px-4 text-xs font-mono truncate" title={r.version}>{r.version}</td>
                  {draw(r.nodes, 'fleet-nodes')}
                  {draw(r.pods, 'fleet-pods')}
                  {draw(r.cpu, 'fleet-cpu')}
                  {draw(r.memory, 'fleet-memory')}
                  {alertsOn && draw(r.alerts, 'fleet-alerts', r.alertsNote)}
                </tr>
              ))}
            </TableBody>
          </Table>
        </div>
      </Card>
    </div>
  )
}
