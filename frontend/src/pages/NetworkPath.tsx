import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { ArrowRight, Route as RouteIcon } from '@/components/ui/icons'
import { api } from '@/services/api'
import type { NetworkPathResult, PathHop, PathLeg, PathStatus } from '@/services/api'
import { useAIContext } from '@/hooks/useAIContext'
import { useClusterFeatures } from '@/hooks/usePrometheusQuery'
import { ActionButton } from '@/components/ui/ActionButton'
import { Badge } from '@/components/ui/Badge'
import type { Tone } from '@/components/ui/badgeTone'
import { Box } from '@/components/ui/Box'
import { Card } from '@/components/ui/Card'
import { Field } from '@/components/ui/Field'
import { PageHead } from '@/components/ui/PageHead'
import PageShell from '@/components/ui/PageShell'
import Select from '@/components/ui/Select'
import { TextField } from '@/components/ui/TextField'
import RouteFallback from '@/components/RouteFallback'
import NotFound from './NotFound'
import { failureText } from '@/utils/failureText'
import { classifyReadFailure, failureFields } from '@/utils/aiContext/readFailure'
import { hopName, hopText, legSummary, nextAsked, noteText, type Asked, type Tr } from './networkPathText'

const KINDS = ['ingress', 'gateway', 'httproute', 'grpcroute', 'service'] as const
const BADGE: Record<PathStatus, Tone> = { ok: 'positive', broken: 'critical', blocked: 'critical', unknown: 'warning', not_visible: 'warning' }
const LEG_BADGE: Record<PathLeg['result'], Tone> = { reachable: 'positive', broken: 'critical', unknown: 'warning' }

function Hop({ hop, tr }: { hop: PathHop; tr: Tr }) {
  const text = hopText(hop, tr)
  return (
    <Box padding="sm" className="min-w-[10rem] max-w-[16rem] text-xs" data-testid="path-hop" data-status={hop.status}>
      <div className="flex items-center gap-1.5">
        <Badge tone={BADGE[hop.status]}>{tr(`networkPath.status.${hop.status}`, hop.status === 'not_visible' ? 'Not visible' : hop.status.charAt(0).toUpperCase() + hop.status.slice(1))}</Badge>
        <span className="text-fg-neutral-muted">{hop.kind}</span>
      </div>
      {hopName(hop) && <div className="mt-1 break-all font-mono text-fg-neutral">{hopName(hop)}</div>}
      {hop.pods && hop.pods.length > 0 && <div className="mt-1 break-all text-fg-neutral-muted">{hop.pods.join(', ')}</div>}
      {text && <div className="mt-1 text-fg-neutral">{text}</div>}
    </Box>
  )
}

// The address opens only while the chart switch (features.networkPath.enabled) is on, as the menu entry does; the server
// answers 404 otherwise. The loading line shows until the features have answered, so a direct visit does not flash
// NotFound; a read of the features that failed says so (it is not "off"). Off, the floating chat is told the address has
// no screen, as its page name still follows the address.
export default function NetworkPath() {
  const { t } = useTranslation()
  const features = useClusterFeatures()
  const waiting = features.isPending || features.isPlaceholderData
  // a read that failed after good values were held leaves the values in place: only one with nothing held is a failure
  const failed = features.isError && !features.data
  const off = !waiting && !failed && features.data?.networkPath?.enabled !== true
  const offLayer = useMemo(() => (off ? { source: 'base' as const, summary: 'network path · switched off in this installation, no screen here', data: { switched_off: true } } : null), [off])
  useAIContext(offLayer, [off])
  if (waiting) return <RouteFallback />
  if (failed) {
    return <p role="alert" className="p-6 text-sm text-fg-critical break-words" data-testid="path-features-error">{t('networkPath.featuresError', 'Could not read which features are on: {{reason}}', { reason: failureText(features.error) })}</p>
  }
  if (off) return <NotFound />
  return <NetworkPathScreen />
}

function NetworkPathScreen() {
  const { t } = useTranslation()
  const tr: Tr = (key, fallback, opts) => t(key, { defaultValue: fallback, ...opts })
  const [kind, setKind] = useState<(typeof KINDS)[number]>('ingress')
  const [namespace, setNamespace] = useState('')
  const [name, setName] = useState('')
  const [port, setPort] = useState('')
  const [from, setFrom] = useState('')
  const [asked, setAsked] = useState<Asked | null>(null)

  // n counts the presses: the same input is a new key, so each press asks again (a fixed policy or a failed first read).
  const q = useQuery<NetworkPathResult>({
    queryKey: ['network-path', asked],
    queryFn: () => api.getNetworkPath(asked!.start, asked!.port, asked!.from),
    enabled: asked !== null,
    retry: false,
    // each press is its own key; leaving the screen drops them, so coming back never shows an earlier trace
    gcTime: 0,
  })

  const ready = namespace.trim() !== '' && name.trim() !== ''
  const snapshot = useMemo(() => {
    if (q.isError) {
      return { source: 'base' as const, summary: `network path · ${asked?.start ?? ''} · trace failed`, data: { start: asked?.start, from: asked?.from, ...failureFields('trace', q.error) } }
    }
    if (q.data) {
      return {
        source: 'base' as const,
        summary: `network path · ${q.data.start} · ${q.data.legs.length} legs`,
        data: { start: q.data.start, from: q.data.from, legs: q.data.legs.map(legSummary), notes: q.data.notes.map((n) => n.code), truncated: q.data.truncated ?? false },
      }
    }
    if (asked && q.isFetching) {
      return { source: 'base' as const, summary: `network path · ${asked.start} · tracing...`, data: { start: asked.start, from: asked.from, tracing: true } }
    }
    return {
      source: 'base' as const,
      summary: 'network path · not traced yet',
      data: { traced: false, kind, namespace: namespace.trim(), name: name.trim(), port: port.trim(), from: from.trim() },
    }
  }, [q.data, q.isError, q.error, q.isFetching, asked, kind, namespace, name, port, from])
  useAIContext(snapshot, [snapshot])

  return (
    <PageShell className="gap-6" data-testid="network-path-page">
      <PageHead
        title={<span className="flex items-center gap-2"><RouteIcon className="h-5 w-5" />{t('nav.networkPath', 'Network Path')}</span>}
        description={t('networkPath.intro', 'Follows the objects from an Ingress, a Gateway, a route or a Service to the pods, and checks NetworkPolicy. It reads objects only: no packet is sent.')}
      />
      <form
        className="grid gap-3 md:grid-cols-4"
        onSubmit={(e) => {
          e.preventDefault()
          if (ready) setAsked((prev) => nextAsked(prev, { kind, namespace, name, port, from }))
        }}
      >
        <Select
          label={t('networkPath.kind', 'Start from')}
          placement="auto"
          testId="path-kind"
          ariaLabel={t('networkPath.kind', 'Start from')}
          value={kind}
          onChange={(v) => setKind(v as (typeof KINDS)[number])}
          options={KINDS.map((k) => ({ value: k, label: k === 'httproute' ? 'HTTPRoute' : k === 'grpcroute' ? 'GRPCRoute' : k.charAt(0).toUpperCase() + k.slice(1) }))}
        />
        <Field label={t('networkPath.namespace', 'Namespace')}>
          {(ids) => <TextField {...ids} mono className="w-full" value={namespace} onChange={(e) => setNamespace(e.target.value)} data-testid="path-namespace" />}
        </Field>
        <Field label={t('networkPath.name', 'Name')}>
          {(ids) => <TextField {...ids} mono className="w-full" value={name} onChange={(e) => setName(e.target.value)} data-testid="path-name" />}
        </Field>
        <Field label={t('networkPath.port', 'Service port (optional)')}>
          {(ids) => <TextField {...ids} mono className="w-full" value={port} onChange={(e) => setPort(e.target.value)} />}
        </Field>
        <Field className="md:col-span-4" label={t('networkPath.from', 'Sender pods (optional)')}>
          {(ids) => <TextField {...ids} mono className="w-full" placeholder="deployment/ingress-nginx/controller" value={from} onChange={(e) => setFrom(e.target.value)} data-testid="path-from" />}
        </Field>
        <div className="md:col-span-4">
          <ActionButton type="submit" variant="brandSolid" loading={q.isFetching} disabled={!ready || q.isFetching} data-testid="path-trace">{t('networkPath.trace', 'Trace')}</ActionButton>
        </div>
      </form>

      {q.isError && <p role="alert" className="text-sm text-fg-critical break-words" data-testid={classifyReadFailure(q.error).refused ? 'path-refused' : 'path-error'}>{failureText(q.error)}</p>}
      {q.data && !q.isError && (
        <div className="space-y-3" data-testid="path-result">
          {q.data.notes.map((n, i) => <p key={i} className="text-sm text-fg-neutral-muted" data-testid="path-note">{noteText(n, tr)}</p>)}
          {q.data.truncated && <p className="text-sm text-fg-neutral-muted">{t('networkPath.truncated', 'Only the first legs are shown.')}</p>}
          {q.data.legs.length === 0 && <p className="text-sm text-fg-neutral-muted" data-testid="path-empty">{t('networkPath.noLegs', 'Nothing to follow from here.')}</p>}
          {q.data.legs.map((leg, i) => (
            <Card key={i} padding="sm" data-testid="path-leg" data-result={leg.result}>
              <div className="mb-2 flex items-center gap-2 text-sm">
                <Badge tone={LEG_BADGE[leg.result]}>{tr(`networkPath.result.${leg.result}`, leg.result.charAt(0).toUpperCase() + leg.result.slice(1))}</Badge>
                <span className="font-mono text-fg-neutral">{leg.match}</span>
              </div>
              <div className="flex flex-wrap items-stretch gap-2">
                {leg.hops.map((h, j) => (
                  <div key={j} className="flex items-center gap-2">
                    {j > 0 && <ArrowRight className="h-4 w-4 text-fg-neutral-subtle" aria-hidden />}
                    <Hop hop={h} tr={tr} />
                  </div>
                ))}
              </div>
            </Card>
          ))}
          {/* kinds with objects, and apart from them the kinds that could not be read (count -1) */}
          {[false, true].map((unread) => {
            const kinds = (q.data.unevaluated ?? []).filter((u) => (u.count < 0) === unread).map((u) => u.kind).join(', ')
            if (!kinds) return null
            return (
              <p key={String(unread)} className="text-xs text-fg-neutral-muted">
                {unread
                  ? tr('networkPath.unevaluatedUnread', 'Policies of these kinds could not be read: {{kinds}}.', { kinds })
                  : tr('networkPath.unevaluated', 'Policies of other kinds exist here and are not read: {{kinds}}.', { kinds })}
              </p>
            )
          })}
        </div>
      )}
    </PageShell>
  )
}
