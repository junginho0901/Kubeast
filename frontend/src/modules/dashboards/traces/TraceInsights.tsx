import { useMemo, useState } from 'react'

import { LinkButton } from '@/components/ui/LinkButton'
import Select from '@/components/ui/Select'
import { Table, TableBody, TableHead, Td, Th } from '@/components/ui/Table'
import { useTranslation } from 'react-i18next'

import type { TraceAnswer } from './traceModel'
import { deepDeps, focusEdges } from './deepDeps'
import { DENSITIES, depCalls, spaced, type Density } from './depGraph'
import { GraphDrawing } from '../panels/NodeGraphPanel'
import { layoutOf, MAX_LAYERS } from '../panels/nodeGraph'
import { serviceSearches } from './searchLinks'
import { QUALITY_KEYS, traceQuality } from './quality'

// What the traces in hand say about their services' calls and about themselves: the dependencies, as a graph and as a table, as far as these
// traces show it ("by N traces"), and a quality table so a person knows how far to trust it. Both are drawn from the
// traces already read and read nothing. `clusters` is each trace's own cluster where they may differ, so that a service's
// search goes to the cluster its trace was read from.
export default function TraceInsights({ traces, cluster, clusters }: { traces: TraceAnswer[]; cluster?: string; clusters?: string[] }) {
  const { t } = useTranslation()
  const deps = useMemo(() => deepDeps(traces), [traces])
  // the service the call table is cut to: its callers above and callees below, the other branches left out
  const [focus, setFocus] = useState('')
  const services = useMemo(() => [...new Set(deps.edges.flatMap((e) => [e.from, e.to]))].sort(), [deps])
  const edges = useMemo(() => (focus && services.includes(focus) ? focusEdges(deps.edges, focus) : deps.edges), [deps, focus, services])
  const [density, setDensity] = useState<Density>('normal')
  // the same calls as a graph; a chain longer than the usual layers gets its own columns
  const graph = useMemo(() => {
    const calls = depCalls(edges, deps.failed)
    return { calls, layout: spaced(layoutOf(calls, { errorsOnly: false, maxLayers: Math.max(MAX_LAYERS, deps.depth) }), density) }
  }, [edges, deps.depth, deps.failed, density])
  // by value: the list of clusters is made anew at each draw
  const across = JSON.stringify(clusters ?? [])
  const searches = useMemo(() => {
    if (deps.edges.length > 0) return []
    const own = JSON.parse(across) as string[]
    const ids = [...new Set(own)]
    if (ids.length < 2) return serviceSearches(traces, ids[0] ?? cluster).map((s) => ({ ...s, cluster: '' }))
    return ids.flatMap((id) => serviceSearches(traces.filter((_, i) => own[i] === id), id).map((s) => ({ ...s, cluster: id })))
  }, [deps, traces, cluster, across])
  const quality = useMemo(() => traces.map(traceQuality), [traces])
  return (
    <div className="flex flex-col gap-3 text-xs" data-testid="trace-insights">
      <section aria-labelledby="trace-deps-h">
        <h3 id="trace-deps-h" className="mb-1 font-medium text-fg-neutral">{t('dashboards.traces.deps.title')}</h3>
        <p className="mb-1 text-fg-neutral-muted" data-testid="trace-deps-basis">{t('dashboards.traces.deps.basis', { count: deps.basedOn })}</p>
        {deps.edges.length === 0 ? (
          <div data-testid="trace-deps-empty">
            <p className="text-fg-neutral-muted">{t('dashboards.traces.deps.none')}</p>
            {searches.length > 0 && (
              <ul className="mt-1 flex flex-col gap-0.5">
                {searches.map((s) => (
                  <li key={`${s.cluster}/${s.service}`}>
                    <LinkButton to={s.href} data-testid="trace-deps-search">{s.cluster ? t('dashboards.traces.deps.searchServiceIn', { service: s.service, cluster: s.cluster }) : t('dashboards.traces.deps.searchService', { service: s.service })}</LinkButton>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : (
          <>
            <p className="mb-1" data-testid="trace-deps-depth">{t('dashboards.traces.deps.depth', { depth: deps.depth, chain: deps.chain.join(' > ') })}</p>
            <div className="mb-1 flex items-center gap-2">
              <span className="text-fg-neutral-muted">{t('dashboards.traces.deps.focus')}</span>
              <Select
                size="xsmall"
                className="w-56"
                value={focus}
                onChange={setFocus}
                options={[{ value: '', label: t('dashboards.traces.deps.focusAll') }, ...services.map((s) => ({ value: s, label: s }))]}
                ariaLabel={t('dashboards.traces.deps.focus')}
                testId="trace-deps-focus"
              />
              <span className="ml-2 text-fg-neutral-muted">{t('dashboards.traces.deps.density')}</span>
              <Select
                size="xsmall"
                className="w-32"
                value={density}
                onChange={(v) => setDensity(v as Density)}
                options={DENSITIES.map((d) => ({ value: d, label: t(`dashboards.traces.deps.densities.${d}`) }))}
                ariaLabel={t('dashboards.traces.deps.density')}
                testId="trace-deps-density"
              />
            </div>
            <div className="mb-2 h-[20rem]" data-testid="trace-deps-graph" data-density={density}>
              <GraphDrawing layout={graph.layout} calls={graph.calls} />
            </div>
            <Table size="compact" className="text-left">
              <caption className="sr-only">{t('dashboards.traces.deps.caption', { count: edges.length })}</caption>
              <TableHead className="bg-bg-layer-default">
                <tr>
                  <Th scope="col" className="font-medium">{t('dashboards.traces.deps.from')}</Th>
                  <Th scope="col" className="font-medium">{t('dashboards.traces.deps.to')}</Th>
                  <Th scope="col" align="right" className="font-medium">{t('dashboards.traces.deps.calls')}</Th>
                  <Th scope="col" align="right" className="font-medium">{t('dashboards.traces.deps.inTraces')}</Th>
                </tr>
              </TableHead>
              <TableBody divided={false} className="text-fg-neutral">
                {edges.map((e) => (
                  <tr key={`${e.from}>${e.to}`} className="border-t border-stroke-neutral-muted" data-testid="trace-deps-row">
                    <Td>{e.from}</Td>
                    <Td>{e.to}</Td>
                    <Td align="right" className="font-mono">{e.calls}</Td>
                    <Td align="right" className="font-mono">{e.traces}</Td>
                  </tr>
                ))}
              </TableBody>
            </Table>
          </>
        )}
      </section>
      <section aria-labelledby="trace-quality-h">
        <h3 id="trace-quality-h" className="mb-1 font-medium text-fg-neutral">{t('dashboards.traces.quality.title')}</h3>
        <Table size="compact" className="text-left">
          <caption className="sr-only">{t('dashboards.traces.quality.caption', { count: quality.length })}</caption>
          <TableHead className="bg-bg-layer-default">
            <tr>
              <Th scope="col" className="font-medium">{t('dashboards.traces.traceId')}</Th>
              <Th scope="col" align="right" className="font-medium">{t('dashboards.traces.quality.spans')}</Th>
              {QUALITY_KEYS.map((k) => <Th key={k} scope="col" align="right" className="font-medium">{t(`dashboards.traces.quality.keys.${k}`)}</Th>)}
            </tr>
          </TableHead>
          <TableBody divided={false} className="text-fg-neutral">
            {quality.map((q) => (
              <tr key={q.traceId} className="border-t border-stroke-neutral-muted" data-testid="trace-quality-row" data-issues={q.issues.length}>
                <Td className="font-mono">{q.traceId.slice(0, 16)}</Td>
                <Td align="right" className="font-mono">{q.spans}</Td>
                {QUALITY_KEYS.map((k) => <Td key={k} align="right" className="font-mono">{q.counts[k] > 0 ? q.counts[k] : '-'}</Td>)}
              </tr>
            ))}
          </TableBody>
        </Table>
      </section>
    </div>
  )
}
