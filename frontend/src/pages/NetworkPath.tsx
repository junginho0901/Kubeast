import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { ArrowRight, Route as RouteIcon } from 'lucide-react'
import { api } from '@/services/api'
import type { NetworkPathResult, PathHop, PathLeg, PathStatus } from '@/services/api'
import { useAIContext } from '@/hooks/useAIContext'
import { useClusterFeatures } from '@/hooks/usePrometheusQuery'
import CustomDropdown from '@/components/CustomDropdown'
import RouteFallback from '@/components/RouteFallback'
import NotFound from './NotFound'
import { failureText } from '@/utils/failureText'
import { classifyReadFailure, failureFields } from '@/utils/aiContext/readFailure'
import { hopName, hopText, legSummary, nextAsked, noteText, type Asked, type Tr } from './networkPathText'

const KINDS = ['ingress', 'gateway', 'httproute', 'grpcroute', 'service'] as const
const LABEL = 'block text-xs font-semibold text-slate-400 mb-1'
const INPUT = 'h-10 w-full rounded-lg border border-control bg-slate-900/60 px-3 text-sm font-mono text-ink focus:border-primary-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-400'
const BADGE: Record<PathStatus, string> = { ok: 'badge-success', broken: 'badge-error', blocked: 'badge-error', unknown: 'badge-warning', not_visible: 'badge-warning' }
const LEG_BADGE: Record<PathLeg['result'], string> = { reachable: 'badge-success', broken: 'badge-error', unknown: 'badge-warning' }

function Hop({ hop, tr }: { hop: PathHop; tr: Tr }) {
  const text = hopText(hop, tr)
  return (
    <div className="min-w-[10rem] max-w-[16rem] rounded-lg border border-slate-700 bg-slate-900/40 p-2 text-xs" data-testid="path-hop" data-status={hop.status}>
      <div className="flex items-center gap-1.5">
        <span className={`badge ${BADGE[hop.status]}`}>{tr(`networkPath.status.${hop.status}`, hop.status === 'not_visible' ? 'Not visible' : hop.status.charAt(0).toUpperCase() + hop.status.slice(1))}</span>
        <span className="text-slate-400">{hop.kind}</span>
      </div>
      {hopName(hop) && <div className="mt-1 break-all font-mono text-ink">{hopName(hop)}</div>}
      {hop.pods && hop.pods.length > 0 && <div className="mt-1 break-all text-slate-400">{hop.pods.join(', ')}</div>}
      {text && <div className="mt-1 text-slate-300">{text}</div>}
    </div>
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
    return <p role="alert" className="p-6 text-sm text-notice-text-failed break-words" data-testid="path-features-error">{t('networkPath.featuresError', 'Could not read which features are on: {{reason}}', { reason: failureText(features.error) })}</p>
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
    <div className="space-y-6" data-testid="network-path-page">
      <div className="page-head">
        <div className="min-w-0">
          <h1 className="text-3xl font-semibold text-ink flex items-center gap-2"><RouteIcon className="h-5 w-5" />{t('nav.networkPath', 'Network Path')}</h1>
          <p className="mt-1 text-sm text-slate-400">{t('networkPath.intro', 'Follows the objects from an Ingress, a Gateway, a route or a Service to the pods, and checks NetworkPolicy. It reads objects only: no packet is sent.')}</p>
        </div>
      </div>
      <form
        className="grid gap-3 md:grid-cols-4"
        onSubmit={(e) => {
          e.preventDefault()
          if (ready) setAsked((prev) => nextAsked(prev, { kind, namespace, name, port, from }))
        }}
      >
        <div><span className={LABEL}>{t('networkPath.kind', 'Start from')}</span>
          <CustomDropdown
            placement="auto"
            testId="path-kind"
            ariaLabel={t('networkPath.kind', 'Start from')}
            value={kind}
            onChange={(v) => setKind(v as (typeof KINDS)[number])}
            options={KINDS.map((k) => ({ value: k, label: k === 'httproute' ? 'HTTPRoute' : k === 'grpcroute' ? 'GRPCRoute' : k.charAt(0).toUpperCase() + k.slice(1) }))}
          />
        </div>
        <label><span className={LABEL}>{t('networkPath.namespace', 'Namespace')}</span><input className={INPUT} value={namespace} onChange={(e) => setNamespace(e.target.value)} data-testid="path-namespace" /></label>
        <label><span className={LABEL}>{t('networkPath.name', 'Name')}</span><input className={INPUT} value={name} onChange={(e) => setName(e.target.value)} data-testid="path-name" /></label>
        <label><span className={LABEL}>{t('networkPath.port', 'Service port (optional)')}</span><input className={INPUT} value={port} onChange={(e) => setPort(e.target.value)} /></label>
        <label className="md:col-span-4"><span className={LABEL}>{t('networkPath.from', 'Sender pods (optional)')}</span><input className={INPUT} placeholder="deployment/ingress-nginx/controller" value={from} onChange={(e) => setFrom(e.target.value)} data-testid="path-from" /></label>
        <div className="md:col-span-4">
          <button type="submit" className="btn btn-primary disabled:opacity-50" disabled={!ready || q.isFetching} data-testid="path-trace">{t('networkPath.trace', 'Trace')}</button>
        </div>
      </form>

      {q.isError && <p role="alert" className="text-sm text-notice-text-failed break-words" data-testid={classifyReadFailure(q.error).refused ? 'path-refused' : 'path-error'}>{failureText(q.error)}</p>}
      {q.data && !q.isError && (
        <div className="space-y-3" data-testid="path-result">
          {q.data.notes.map((n, i) => <p key={i} className="text-sm text-slate-300" data-testid="path-note">{noteText(n, tr)}</p>)}
          {q.data.truncated && <p className="text-sm text-slate-300">{t('networkPath.truncated', 'Only the first legs are shown.')}</p>}
          {q.data.legs.length === 0 && <p className="text-sm text-slate-400" data-testid="path-empty">{t('networkPath.noLegs', 'Nothing to follow from here.')}</p>}
          {q.data.legs.map((leg, i) => (
            <div key={i} className="rounded-xl border border-slate-700 p-3" data-testid="path-leg" data-result={leg.result}>
              <div className="mb-2 flex items-center gap-2 text-sm">
                <span className={`badge ${LEG_BADGE[leg.result]}`}>{tr(`networkPath.result.${leg.result}`, leg.result.charAt(0).toUpperCase() + leg.result.slice(1))}</span>
                <span className="font-mono text-slate-200">{leg.match}</span>
              </div>
              <div className="flex flex-wrap items-stretch gap-2">
                {leg.hops.map((h, j) => (
                  <div key={j} className="flex items-center gap-2">
                    {j > 0 && <ArrowRight className="h-4 w-4 text-slate-500" aria-hidden />}
                    <Hop hop={h} tr={tr} />
                  </div>
                ))}
              </div>
            </div>
          ))}
          {q.data.unevaluated && q.data.unevaluated.length > 0 && (
            <p className="text-xs text-slate-400">{tr('networkPath.unevaluated', 'Policies of other kinds exist here and are not read: {{kinds}}.', { kinds: q.data.unevaluated.map((u) => `${u.kind}`).join(', ') })}</p>
          )}
        </div>
      )}
    </div>
  )
}
