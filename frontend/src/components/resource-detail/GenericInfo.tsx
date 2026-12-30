import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api } from '@/services/api'
import { InfoSection, InfoRow, KeyValueTags, ConditionsTable, EventsSection, Tx } from './DetailCommon'
import { DescribeFailure } from './DescribeFailure'
import { fmtRel, fmtTs } from './detailFormat'
import { apiGroupOf } from './crDetail'
import { genericObjectLayer } from './drawerObjectLayer'
import { kindToPlural } from './utils'
import { useDrawerFollowsEvents } from './useDrawerFollowsEvents'
import { useResourceDetailOverlay } from '@/hooks/useResourceDetailOverlay'
import { Badge } from '@/components/ui/Badge'
import type { Tone } from '@/components/ui/badgeTone'

interface Props {
  name: string
  namespace?: string
  kind: string
  // the apiVersion the drawer was opened with, which names the group before the object is read
  apiVersion?: string
  rawJson?: Record<string, unknown>
}

export default function GenericInfo({ name, namespace, kind, apiVersion, rawJson }: Props) {
  const meta = (rawJson?.metadata ?? {}) as Record<string, unknown>
  const spec = (rawJson?.spec ?? {}) as Record<string, unknown>
  const status = (rawJson?.status ?? {}) as Record<string, unknown>
  const labels = (meta.labels ?? {}) as Record<string, string>
  const annotations = (meta.annotations ?? {}) as Record<string, string>

  // the events kubectl describe lists about the object; of the object's own group where a Kind has two. The read waits
  // until an apiVersion names the group (the drawer's, else the object's) and is kept under it, so a describe of the group
  // discovery prefers never stands for the object of another.
  const named = apiVersion ?? rawJson?.apiVersion
  const groupKnown = typeof named === 'string' && named !== ''
  const group = apiGroupOf(named)
  const describeKey = ['generic-describe', kind, namespace, name, group]
  const { data: describe, isLoading, error } = useQuery({
    queryKey: describeKey,
    queryFn: () => api.describeGenericResource(group ? `${kindToPlural(kind)}.${group}` : kindToPlural(kind), name, namespace),
    enabled: !!name && groupKnown,
    retry: false,
  })
  useDrawerFollowsEvents({ describeKey, answer: describe, kind, namespace, name })
  const refused =(error as { response?: { data?: { detail?: string } } } | null)?.response?.data?.detail

  const layer = useMemo(() => genericObjectLayer(rawJson, describe), [rawJson, describe])
  useResourceDetailOverlay({ kind, name, namespace, extras: layer })

  // the fields this view knows how to show; a section with none of them is left out (the YAML tab has the rest)
  const statusShown = typeof status.phase === 'string' || typeof status.replicas === 'number' || Array.isArray(status.conditions)
  const specShown = typeof spec.replicas === 'number' || ['type', 'clusterIP', 'nodeName', 'serviceAccountName'].some((k) => typeof spec[k] === 'string') ||
    Array.isArray(spec.containers) || Array.isArray(spec.ports)

  return (
    <>
      {/* a describe that failed: the reason, and that what shows is the object as it was read, not its describe */}
      <DescribeFailure error={describe ? null : error} showingRow className="mb-2" />
      <InfoSection title="Basic info">
        <div className="space-y-2">
          <InfoRow label="Kind" value={kind} />
          <InfoRow label="Name" value={name} />
          {namespace && <InfoRow label="Namespace" value={namespace} />}
          <InfoRow label="API version" value={String(rawJson?.apiVersion ?? '-')} />
          <InfoRow label="Created" value={meta.creationTimestamp ? `${fmtTs(meta.creationTimestamp as string)} (${fmtRel(meta.creationTimestamp as string)})` : '-'} />
          {typeof meta.uid === 'string' && <InfoRow label="UID" value={<span className="font-mono text-xs">{meta.uid}</span>} />}
        </div>
      </InfoSection>

      {statusShown && (
        <InfoSection title="Status">
          <div className="space-y-2">
            {typeof status.phase === 'string' && (
              <InfoRow label="Phase" value={<Badge tone={phaseTone(status.phase)}>{status.phase}</Badge>} />
            )}
            {typeof status.replicas === 'number' && (
              <InfoRow label="Replicas" value={`${(status.readyReplicas as number) ?? 0}/${status.replicas}`} />
            )}
            {Array.isArray(status.conditions) && (
              <div className="mt-2">
                <ConditionsTable conditions={status.conditions as any[]} />
              </div>
            )}
          </div>
        </InfoSection>
      )}

      {specShown && (
        <InfoSection title="Spec">
          <div className="space-y-2">
            {typeof spec.replicas === 'number' && <InfoRow label="Desired replicas" value={String(spec.replicas)} />}
            {typeof spec.type === 'string' && <InfoRow label="Type" value={spec.type} />}
            {typeof spec.clusterIP === 'string' && <InfoRow label="Cluster IP" value={spec.clusterIP} />}
            {typeof spec.nodeName === 'string' && <InfoRow label="Node" value={spec.nodeName} />}
            {typeof spec.serviceAccountName === 'string' && <InfoRow label="ServiceAccount" value={spec.serviceAccountName} />}
            {Array.isArray(spec.containers) && (
              <div className="mt-2">
                <p className="text-xs text-fg-neutral-subtle mb-1"><Tx>Containers</Tx></p>
                <div className="space-y-1">
                  {(spec.containers as any[]).map((c: any, i: number) => (
                    <div key={i} className="text-xs text-fg-neutral break-words">
                      <span className="font-medium">{c.name}</span>
                      <span className="text-fg-neutral-subtle ml-2">{c.image}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
            {Array.isArray(spec.ports) && (
              <div className="mt-2">
                <p className="text-xs text-fg-neutral-subtle mb-1"><Tx>Ports</Tx></p>
                {(spec.ports as any[]).map((p: any, i: number) => (
                  <div key={i} className="text-xs text-fg-neutral break-words">
                    {p.name && <span className="font-medium">{p.name}: </span>}
                    {p.port}{p.targetPort ? ` → ${p.targetPort}` : ''} {p.protocol && `(${p.protocol})`}
                  </div>
                ))}
              </div>
            )}
          </div>
        </InfoSection>
      )}

      {Object.keys(labels).length > 0 && (
        <InfoSection title="Labels">
          <KeyValueTags data={labels} />
        </InfoSection>
      )}

      {Object.keys(annotations).length > 0 && (
        <InfoSection title="Annotations">
          <KeyValueTags data={annotations} />
        </InfoSection>
      )}

      <EventsSection events={describe?.events} error={describe?.events_error ?? (describe ? undefined : refused)} loading={isLoading || !groupKnown} />
    </>
  )
}

function phaseTone(phase: string): Tone {
  const p = phase.toLowerCase()
  if (['running', 'active', 'bound', 'succeeded'].includes(p)) return 'positive'
  if (['pending'].includes(p)) return 'warning'
  if (['failed', 'error', 'crashloopbackoff'].includes(p)) return 'critical'
  return 'informative'
}
