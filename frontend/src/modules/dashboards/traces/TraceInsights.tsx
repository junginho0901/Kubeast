import { useMemo, useState } from 'react'

import CustomDropdown from '@/components/CustomDropdown'
import { Link } from 'react-router-dom'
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
// traces already read and read nothing.
export default function TraceInsights({ traces, cluster }: { traces: TraceAnswer[]; cluster?: string }) {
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
  const searches = useMemo(() => (deps.edges.length === 0 ? serviceSearches(traces, cluster) : []), [deps, traces, cluster])
  const quality = useMemo(() => traces.map(traceQuality), [traces])
  return (
    <div className="flex flex-col gap-3 text-xs" data-testid="trace-insights">
      <section aria-labelledby="trace-deps-h">
        <h3 id="trace-deps-h" className="mb-1 font-medium text-slate-300">{t('dashboards.traces.deps.title')}</h3>
        <p className="mb-1 text-slate-400" data-testid="trace-deps-basis">{t('dashboards.traces.deps.basis', { count: deps.basedOn })}</p>
        {deps.edges.length === 0 ? (
          <div data-testid="trace-deps-empty">
            <p className="text-slate-400">{t('dashboards.traces.deps.none')}</p>
            {searches.length > 0 && (
              <ul className="mt-1 flex flex-col gap-0.5">
                {searches.map((s) => (
                  <li key={s.service}>
                    <Link to={s.href} className="rounded-sm text-primary-400 hover:underline focus-visible:outline-2 focus-visible:outline-primary-400" data-testid="trace-deps-search">{t('dashboards.traces.deps.searchService', { service: s.service })}</Link>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : (
          <>
            <p className="mb-1" data-testid="trace-deps-depth">{t('dashboards.traces.deps.depth', { depth: deps.depth, chain: deps.chain.join(' > ') })}</p>
            <div className="mb-1 flex items-center gap-2">
              <span className="text-slate-400">{t('dashboards.traces.deps.focus')}</span>
              <CustomDropdown
                size="sm"
                className="w-56"
                value={focus}
                onChange={setFocus}
                options={[{ value: '', label: t('dashboards.traces.deps.focusAll') }, ...services.map((s) => ({ value: s, label: s }))]}
                ariaLabel={t('dashboards.traces.deps.focus')}
                testId="trace-deps-focus"
              />
              <span className="ml-2 text-slate-400">{t('dashboards.traces.deps.density')}</span>
              <CustomDropdown
                size="sm"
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
            <table className="w-full text-left">
              <caption className="sr-only">{t('dashboards.traces.deps.caption', { count: edges.length })}</caption>
              <thead className="bg-slate-800 text-slate-400">
                <tr>
                  <th scope="col" className="px-1 py-0.5 font-medium">{t('dashboards.traces.deps.from')}</th>
                  <th scope="col" className="px-1 py-0.5 font-medium">{t('dashboards.traces.deps.to')}</th>
                  <th scope="col" className="px-1 py-0.5 text-right font-medium">{t('dashboards.traces.deps.calls')}</th>
                  <th scope="col" className="px-1 py-0.5 text-right font-medium">{t('dashboards.traces.deps.inTraces')}</th>
                </tr>
              </thead>
              <tbody className="text-slate-100">
                {edges.map((e) => (
                  <tr key={`${e.from}>${e.to}`} className="border-t border-hairline" data-testid="trace-deps-row">
                    <td className="px-1 py-1">{e.from}</td>
                    <td className="px-1 py-1">{e.to}</td>
                    <td className="px-1 py-1 text-right font-mono">{e.calls}</td>
                    <td className="px-1 py-1 text-right font-mono">{e.traces}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </section>
      <section aria-labelledby="trace-quality-h">
        <h3 id="trace-quality-h" className="mb-1 font-medium text-slate-300">{t('dashboards.traces.quality.title')}</h3>
        <table className="w-full text-left">
          <caption className="sr-only">{t('dashboards.traces.quality.caption', { count: quality.length })}</caption>
          <thead className="bg-slate-800 text-slate-400">
            <tr>
              <th scope="col" className="px-1 py-0.5 font-medium">{t('dashboards.traces.traceId')}</th>
              <th scope="col" className="px-1 py-0.5 text-right font-medium">{t('dashboards.traces.quality.spans')}</th>
              {QUALITY_KEYS.map((k) => <th key={k} scope="col" className="px-1 py-0.5 text-right font-medium">{t(`dashboards.traces.quality.keys.${k}`)}</th>)}
            </tr>
          </thead>
          <tbody className="text-slate-100">
            {quality.map((q) => (
              <tr key={q.traceId} className="border-t border-hairline" data-testid="trace-quality-row" data-issues={q.issues.length}>
                <td className="px-1 py-1 font-mono">{q.traceId.slice(0, 16)}</td>
                <td className="px-1 py-1 text-right font-mono">{q.spans}</td>
                {QUALITY_KEYS.map((k) => <td key={k} className="px-1 py-1 text-right font-mono">{q.counts[k] > 0 ? q.counts[k] : '-'}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  )
}
