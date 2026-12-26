import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { RefreshCw } from '@/components/ui/icons'
import { api } from '@/services/api'
import type { NetflowGroup } from '@/services/api/types'
import { useCluster } from '@/contexts/ClusterContext'
import { useClusterFeatures } from '@/hooks/usePrometheusQuery'
import { usePermission } from '@/hooks/usePermission'
import { networkFlowsEnabledFor } from '@/utils/features'
import { formatAge } from '@/utils/time'
import Select from '@/components/ui/Select'
import { InfoSection, SectionLoading, SectionEmpty, SectionFailed } from './DetailCommon'
import NetworkPolicyCheckModal, { type NetpolCheckInitial } from './NetworkPolicyCheckModal'
import { checkInitial, endLabel, isSelf, policyRefs, type FlowSelf } from './netflowText'
import { Table, TableHead, TableBody } from '@/components/ui/Table'
import { Badge } from '@/components/ui/Badge'
import type { Tone } from '@/components/ui/badgeTone'
import { IconButton } from '@/components/ui/IconButton'
import { ActionButton } from '@/components/ui/ActionButton'
import { LinkButton } from '@/components/ui/LinkButton'

// "Recent flows": the connections the cluster's Hubble Relay saw to and from this pod or workload, folded
// per connection. A sensitive read (audited), so it loads when asked. A dropped connection opens the
// NetworkPolicy check for it, which names the rule.

type Tr = (key: string, fallback: string, options?: Record<string, unknown>) => string

const VERDICT_TONE: Record<string, Tone> = { FORWARDED: 'positive', DROPPED: 'critical', ERROR: 'critical', AUDIT: 'warning' }

function GroupRow({ g, self, tr, onWhy }: { g: NetflowGroup; self: FlowSelf; tr: Tr; onWhy: (init: NetpolCheckInitial) => void }) {
  const incoming = isSelf(g.destination, self)
  const peer = incoming ? g.source : g.destination
  const refs = policyRefs(g)
  const why = g.verdict === 'DROPPED' ? checkInitial(g, self) : null
  return (
    <tr className="text-fg-neutral align-top" data-testid="netflow-row">
      <td className="py-1.5 pr-2"><Badge tone={VERDICT_TONE[g.verdict]} data-testid="netflow-verdict">{g.verdict}</Badge></td>
      <td className="py-1.5 pr-2 whitespace-nowrap text-fg-neutral-muted">{incoming ? tr('netflows.in', 'in') : tr('netflows.out', 'out')}</td>
      <td className="py-1.5 pr-2 font-mono break-all" data-testid="netflow-peer">{endLabel(peer, self.namespace)}</td>
      <td className="py-1.5 pr-2 font-mono whitespace-nowrap">{g.protocol || '-'} {g.destination.port || ''}</td>
      <td className="py-1.5 pr-2 whitespace-nowrap" title={tr('netflows.repliesTitle', '{{n}} replies', { n: g.replies, count: g.replies })}>{g.count}</td>
      <td className="py-1.5 pr-2 whitespace-nowrap text-fg-neutral-muted" title={g.last}>{formatAge(g.last)}</td>
      <td className="py-1.5 text-fg-neutral break-words">
        {g.drop_reason && <span className="text-fg-critical-contrast" data-testid="netflow-reason">{g.drop_reason}</span>}
        {refs.allowed.length > 0 && <span className="text-fg-neutral-muted">{tr('netflows.allowedBy', 'allowed by {{list}}', { list: refs.allowed.join(', ') })}</span>}
        {refs.denied.length > 0 && <span className="text-fg-critical-contrast">{tr('netflows.deniedBy', 'denied by {{list}}', { list: refs.denied.join(', ') })}</span>}
        {why && (
          <LinkButton className="ml-2" onClick={() => onWhy(why)} data-testid="netflow-why">
            {tr('netflows.why', 'Why?')}
          </LinkButton>
        )}
      </td>
    </tr>
  )
}

export default function NetworkFlows({ kind, namespace, name }: { kind: string; namespace: string; name: string }) {
  const { t } = useTranslation()
  const tr: Tr = (key, fallback, options) => t(key, { defaultValue: fallback, ...options })
  const { currentCluster } = useCluster()
  const features = useClusterFeatures().data
  const { has } = usePermission()
  const [asked, setAsked] = useState(false)
  const [since, setSince] = useState('15m')
  const [verdict, setVerdict] = useState<'all' | 'dropped' | 'audit'>('all')
  const [why, setWhy] = useState<NetpolCheckInitial | null>(null)
  const on = networkFlowsEnabledFor(features, currentCluster) && has('resource.networkflow.read')
  const calico = features?.networkFlows?.providers?.[currentCluster] === 'calico'
  const self: FlowSelf = { kind, namespace, name }
  const flows = useQuery({
    queryKey: ['cluster', 'networkflows', namespace, kind, name, since, verdict],
    queryFn: () => api.getNetworkFlows(namespace, { kind, name, since, verdict: verdict === 'all' ? undefined : verdict.toUpperCase() }),
    enabled: on && asked,
    retry: false,
    staleTime: 15_000,
    refetchOnWindowFocus: false,
  })
  if (!on) return null
  const res = flows.data
  const errorText = (flows.error as any)?.response?.data?.detail ?? (flows.error as Error | null)?.message
  return (
    <InfoSection
      title="Recent flows"
      actions={asked ? (
        <div className="flex flex-wrap items-center gap-2">
          <Select
            size="xsmall"
            value={since}
            onChange={setSince}
            options={['5m', '15m', '1h'].map((v) => ({ value: v, label: tr('netflows.window', 'last {{w}}', { w: v }), testId: `netflow-window-opt-${v}` }))}
            testId="netflow-window"
          />
          <Select
            size="xsmall"
            value={verdict}
            onChange={(v) => setVerdict(v === 'dropped' || v === 'audit' ? v : 'all')}
            options={[
              { value: 'all', label: tr('netflows.all', 'All'), testId: 'netflow-verdict-opt-all' },
              { value: 'dropped', label: tr('netflows.droppedOnly', 'Dropped only'), testId: 'netflow-verdict-opt-dropped' },
              // Audit is a Hubble verdict: offered for a Relay, not for Calico's Whisker
              ...(calico ? [] : [{ value: 'audit', label: tr('netflows.auditOnly', 'Audit only'), testId: 'netflow-verdict-opt-audit' }]),
            ]}
            testId="netflow-verdict-filter"
          />
          <IconButton onClick={() => flows.refetch()} aria-label={tr('netflows.refresh', 'Refresh')} data-testid="netflow-refresh" loading={flows.isFetching} icon={<RefreshCw className="w-3.5 h-3.5" />} />
        </div>
      ) : undefined}
    >
      <div className="space-y-2 text-xs overflow-x-auto" data-testid="netflow-section">
        {!asked ? (
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-fg-neutral-muted">
              {calico
                ? tr('netflows.introCalico', "Connections Calico's Whisker saw to and from this {{kind}}, counted in packets. Calico names the pods of one ReplicaSet or Job together. Reading them is recorded in the audit log.", { kind })
                : tr('netflows.intro', "Connections the cluster's Hubble Relay saw to and from this {{kind}}. Reading them is recorded in the audit log.", { kind })}
            </p>
            <ActionButton size="xsmall" className="shrink-0" onClick={() => setAsked(true)} data-testid="netflow-load">
              {tr('netflows.load', 'Show flows')}
            </ActionButton>
          </div>
        ) : flows.isLoading ? (
          <SectionLoading label={tr('common.loading', 'Loading…')} />
        ) : errorText ? (
          <SectionFailed data-testid="netflow-error">{errorText}</SectionFailed>
        ) : !res || res.groups.length === 0 ? (
          <SectionEmpty data-testid="netflow-none" />
        ) : (
          <Table size="dense" data-testid="netflow-table">
            <TableHead>
              <tr>
                <th className="text-left py-1 pr-2 font-medium">{tr('netflows.verdict', 'Verdict')}</th>
                <th className="text-left py-1 pr-2 font-medium" />
                <th className="text-left py-1 pr-2 font-medium">{tr('netflows.peer', 'Peer')}</th>
                <th className="text-left py-1 pr-2 font-medium">{tr('netflows.port', 'Port')}</th>
                <th className="text-left py-1 pr-2 font-medium">{tr('netflows.count', 'Flows')}</th>
                <th className="text-left py-1 pr-2 font-medium">{tr('netflows.last', 'Last')}</th>
                <th className="text-left py-1 font-medium">{tr('netflows.reason', 'Reason · policy')}</th>
              </tr>
            </TableHead>
            <TableBody>
              {res.groups.map((g, i) => <GroupRow key={i} g={g} self={self} tr={tr} onWhy={setWhy} />)}
            </TableBody>
          </Table>
        )}
        {res && res.truncated && <p className="text-fg-neutral-subtle">{tr('netflows.truncated', 'The Relay had more flows than were read ({{n}}); a shorter window shows the most recent ones.', { n: res.flows.length })}</p>}
        {res?.redacted && <p className="text-fg-neutral-subtle">{tr('netflows.redacted', 'Peers outside your namespaces show their namespace and address only.')}</p>}
        {res && (res.lost_events ?? 0) > 0 && <p className="text-fg-warning-contrast">{tr('netflows.lost', 'Hubble reported {{n}} lost events: some flows may be missing.', { n: res.lost_events, count: res.lost_events })}</p>}
        {res?.pods_unread && <p className="text-fg-warning-contrast" data-testid="netflow-pods-unread">{tr('netflows.podsUnread', 'The Pods of this {{kind}} could not be listed: flows that name no workload may be missing.', { kind })}</p>}
        {(res?.pods_left_out ?? 0) > 0 && <p className="text-fg-warning-contrast" data-testid="netflow-pods-left-out">{tr('netflows.podsLeftOut', '{{n}} Pods of this {{kind}} were not asked for by name: flows that name no workload may be missing.', { n: res?.pods_left_out, count: res?.pods_left_out, kind })}</p>}
      </div>
      {why && <NetworkPolicyCheckModal self={`${kind.toLowerCase()}/${namespace}/${name}`} selfName={name} namespace={namespace} initial={why} onClose={() => setWhy(null)} />}
    </InfoSection>
  )
}
