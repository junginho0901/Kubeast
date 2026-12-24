import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { ShieldCheck } from '@/components/ui/icons'
import { api, isForbiddenError } from '@/services/api'
import type { NetpolDirection } from '@/services/api/types'
import { TagGroup } from '@/components/ui/TagGroup'
import { InfoSection } from './DetailCommon'
import { ListReadFailure } from './DescribeFailure'
import { ResourceLink } from './ResourceLink'
import NetworkPolicyCheckModal from './NetworkPolicyCheckModal'
import { peerText, portsText, unevaluatedText, type Tr } from './netpolText'
import { usePagination } from './usePagination'
import { ActionButton } from '@/components/ui/ActionButton'

// "NetworkPolicies": the NetworkPolicies that select this pod (or a workload's pods by its template),
// per direction, with what their rules allow, and the window that checks one connection. Nothing is
// shown when the policies cannot be read.

function DirectionBlock({ title, dir, incoming, namespace, tr }: { title: string; dir: NetpolDirection; incoming: boolean; namespace: string; tr: Tr }) {
  const { items: paged, nav } = usePagination(dir.policies, 10)
  return (
    <div className="space-y-1.5" data-testid={incoming ? 'netpol-ingress' : 'netpol-egress'}>
      <div className="text-xs font-medium text-fg-neutral">{title}</div>
      {!dir.isolated ? (
        <p className="text-xs text-fg-neutral-muted" data-testid="netpol-not-isolated">{tr('netpolCheck.notIsolated', 'Not isolated: every connection is allowed.')}</p>
      ) : (
        <>
          <p className="text-xs text-fg-warning-contrast" data-testid="netpol-isolated">
            {tr('netpolCheck.isolatedBy', 'Isolated by {{n}} policies: only what their rules allow.', { n: dir.policies.length, count: dir.policies.length })}
          </p>
          <ul className="space-y-1.5">
            {paged.map((p) => (
              <li key={p.name} className="border-b border-stroke-neutral-muted py-2 text-xs break-words" data-testid="netpol-policy">
                <ResourceLink kind="NetworkPolicy" name={p.name} namespace={namespace} />
                {p.rules.length === 0 ? (
                  <span className="ml-2 text-fg-critical-contrast">{tr('netpolCheck.noRules', 'No rules: denies all.')}</span>
                ) : (
                  <ul className="mt-1 space-y-0.5 text-fg-neutral">
                    {p.rules.map((r, i) => (
                      <li key={i} data-testid="netpol-rule">
                        <TagGroup size="t2" items={[
                          { label: tr('netpolCheck.rule', 'Rule {{n}}', { n: i + 1 }) },
                          ...(r.peers.length === 0
                            ? [{ label: incoming ? tr('netpolCheck.fromAnywhere', 'from anywhere') : tr('netpolCheck.toAnywhere', 'to anywhere') }]
                            : r.peers.map((peer) => ({ label: peerText(peer, tr) }))),
                        ]} />
                        <span className="text-fg-neutral-subtle"> — </span>
                        <span className="font-mono">{portsText(r.ports, tr)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
          {nav}
        </>
      )}
    </div>
  )
}

export default function NetworkPolicies({ kind, namespace, name }: { kind: string; namespace: string; name: string }) {
  const { t } = useTranslation()
  const tr: Tr = (key, fallback, options) => t(key, { defaultValue: fallback, ...options })
  const [checking, setChecking] = useState(false)
  const { data, error } = useQuery({
    queryKey: ['cluster', 'networkpolicies', 'effective', namespace, kind, name],
    queryFn: () => api.getEffectiveNetworkPolicies(namespace, kind, name),
    enabled: !!namespace && !!name,
    retry: false,
  })
  if (!data && !error) return null
  const self = `${kind.toLowerCase()}/${namespace}/${name}`
  return (
    <InfoSection
      title="NetworkPolicies"
      actions={
        <ActionButton
          size="xsmall"
          onClick={() => setChecking(true)}
          // the check reads with the same permission the refused read needed: it would be refused the same
          disabled={isForbiddenError(error)}
          data-testid="netpol-check-open"
          prefixIcon={<ShieldCheck className="w-3.5 h-3.5" />}
        >
          {tr('netpolCheck.open', 'Check a connection')}
        </ActionButton>
      }
    >
      {error ? <ListReadFailure error={error} list="NetworkPolicies" /> : null}
      {data ? (
      <div className="space-y-3" data-testid="netpol-section">
        {data.host_network && <p className="text-xs text-fg-warning-contrast">{tr('netpolCheck.hostNetwork', 'This pod uses the host network: whether policies apply to it depends on the network plugin.')}</p>}
        <DirectionBlock title={tr('netpolCheck.incoming', 'Incoming')} dir={data.ingress} incoming namespace={namespace} tr={tr} />
        <DirectionBlock title={tr('netpolCheck.outgoing', 'Outgoing')} dir={data.egress} incoming={false} namespace={namespace} tr={tr} />
        {data.unevaluated.length > 0 && (
          <p className="text-xs text-fg-warning-contrast" data-testid="netpol-unevaluated">
            {tr('netpolCheck.unevaluated', 'Not part of this view: {{list}}. These can also allow or block connections.', { list: unevaluatedText(data.unevaluated, tr) })}
          </p>
        )}
      </div>
      ) : null}
      {checking && <NetworkPolicyCheckModal self={self} selfName={name} namespace={namespace} onClose={() => setChecking(false)} />}
    </InfoSection>
  )
}
