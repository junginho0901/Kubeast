import { useTranslation } from 'react-i18next'

import { Box } from '@/components/ui/Box'
import Select from '@/components/ui/Select'
import { Table, TableBody, TableHead } from '@/components/ui/Table'
import { formatTime } from '../../zoneTime'
import '../../strings'
import { EVENT_LIMIT, usageBar, type EventRow, type JobPodFact, type NodeFact, type UsageBar, type UsageRow } from './facts'
import { formatCpu, formatMemory } from './quantity'
import { UsageGraphButton } from './UsageGraphView'
import type { UsageGraphTarget } from './usageGraph'
import { LOG_TAIL_LINES, type Part } from './useEnrich'

const P = 'dashboards.alertEnrich'

// A read that did not give its answer says why.
export function PartNote({ part, name }: { part: Part<unknown>; name: string }) {
  const { t } = useTranslation()
  if (part.state === 'loading') return <p className="text-xs text-fg-neutral-subtle">{t('common.loading', { defaultValue: 'Loading…' })}</p>
  if (part.state === 'failed') return <p className="text-xs text-fg-critical-contrast" data-testid="enrich-unreadable">{t(`${P}.unreadable`, { part: t(`${P}.parts.${name}`), reason: part.reason })}</p>
  if (part.state === 'forbidden') return <p className="text-xs text-fg-neutral-subtle" data-testid="enrich-forbidden">{t(`${P}.forbidden`, { part: t(`${P}.parts.${name}`) })}</p>
  if (part.state === 'no-metrics') return <p className="text-xs text-fg-neutral-subtle">{t(`${P}.${name === 'nodeUsage' ? 'noNodeMetrics' : 'noMetrics'}`)}</p>
  return null
}

export function EventsTable({ events, total = events.length }: { events: EventRow[]; total?: number }) {
  const { t } = useTranslation()
  if (events.length === 0) return <p className="text-xs text-fg-neutral-subtle">{t(`${P}.eventsNone`)}</p>
  return (
    <>
      <ul className="space-y-1 text-xs" data-testid="enrich-events">
        {events.map((e, i) => (
          <li key={i} className="flex gap-2">
            <span className="w-[130px] shrink-0 text-fg-neutral-subtle">{formatTime(e.last)}</span>
            <span className={`w-[110px] shrink-0 break-all ${e.type === 'Warning' ? 'text-fg-warning-contrast' : 'text-fg-neutral'}`}>{e.reason}</span>
            <span className="min-w-0 break-words text-fg-neutral">{e.message}{e.count > 1 ? ` (${t(`${P}.eventCount`, { count: e.count })})` : ''}</span>
          </li>
        ))}
      </ul>
      {total > EVENT_LIMIT && <p className="mt-1 text-xs text-fg-neutral-subtle" data-testid="enrich-events-cut">{t(`${P}.eventsCut`, { count: EVENT_LIMIT })}</p>}
    </>
  )
}

function amount(resource: 'cpu' | 'memory', v: number | null, none: string): string {
  if (v === null) return none
  return resource === 'cpu' ? formatCpu(v) : formatMemory(v)
}

export function UsageTable({ rows }: { rows: UsageRow[] }) {
  const { t } = useTranslation()
  const none = t(`${P}.notSet`)
  return (
    <Table size="dense" data-testid="enrich-usage">
      <TableHead>
        <tr className="text-left text-fg-neutral-subtle">
          <th className="py-0.5 font-normal">{t(`${P}.usageCols.resource`)}</th>
          <th className="py-0.5 font-normal">{t(`${P}.usageCols.used`)}</th>
          <th className="py-0.5 font-normal">{t(`${P}.usageCols.request`)}</th>
          <th className="py-0.5 font-normal">{t(`${P}.usageCols.limit`)}</th>
        </tr>
      </TableHead>
      <TableBody divided={false}>
        {rows.map((r) => (
          <tr key={r.resource} className="text-fg-neutral">
            <td className="py-0.5">{t(`${P}.${r.resource}`)}</td>
            <td className="py-0.5">{r.used === null ? '-' : amount(r.resource, r.used, '-')}{r.percentOfLimit !== null ? ` (${r.percentOfLimit}%)` : ''}</td>
            <td className="py-0.5">{amount(r.resource, r.request, none)}</td>
            <td className="py-0.5">{amount(r.resource, r.limit, none)}</td>
          </tr>
        ))}
      </TableBody>
    </Table>
  )
}

// Each resource's use as a bar with a line at its request and one at its limit; none for a row without a use or without
// either value. It reads only what UsageTable shows.
export function UsageBars({ rows, graph }: { rows: UsageRow[]; graph?: UsageGraphTarget }) {
  const { t } = useTranslation()
  const bars = rows.map((r) => ({ r, bar: usageBar(r) })).filter((b): b is { r: UsageRow; bar: UsageBar } => b.bar !== null)
  if (bars.length === 0) return null
  return (
    <ul className="mt-1 space-y-1 text-xs" data-testid="enrich-usage-bars">
      {bars.map(({ r, bar }) => {
        const text = t(`${P}.usageBarLabel`, { resource: t(`${P}.${r.resource}`), used: amount(r.resource, r.used, '-'), request: amount(r.resource, r.request, t(`${P}.notSet`)), limit: amount(r.resource, r.limit, t(`${P}.notSet`)) })
        return (
          <li key={r.resource} className="flex flex-wrap items-center gap-2" data-testid="enrich-usage-bar">
            <span className="w-14 shrink-0 text-fg-neutral-muted">{t(`${P}.${r.resource}`)}</span>
            <span role="img" aria-label={text} title={text} data-usage-track="" className="relative h-3 min-w-0 flex-1 rounded-full bg-bg-neutral-weak forced-colors:border forced-colors:border-solid">
              <span className="absolute inset-y-0 left-0 rounded-full bg-bg-informative-solid forced-color-adjust-none" style={{ width: `${bar.usedPct}%` }} data-testid="enrich-usage-used" />
              {bar.requestPct !== null && <span className="absolute -inset-y-0.5 w-px bg-bg-neutral-solid forced-color-adjust-none" style={{ left: `${bar.requestPct}%` }} data-testid="enrich-usage-request-line" />}
              {bar.limitPct !== null && <span className="absolute -inset-y-0.5 w-0.5 bg-bg-neutral-inverted forced-color-adjust-none" style={{ left: `calc(${bar.limitPct}% - 2px)` }} data-testid="enrich-usage-limit-line" />}
            </span>
            {graph && <UsageGraphButton row={r} target={graph} />}
          </li>
        )
      })}
    </ul>
  )
}

export function NodeAllocation({ node, use }: { node: NodeFact; use: { cpu: string; memory: string } | null }) {
  const { t } = useTranslation()
  if (node.allocated.length === 0 && !use) return null
  return (
    <div data-testid="enrich-node">
      <h4 className="mb-1 text-label-title text-fg-neutral-muted">{t(`${P}.nodeAllocation`)} · {t(`${P}.nodeAllocationFor`, { node: node.name })}</h4>
      {use && <p className="mb-1 text-xs text-fg-neutral">{t(`${P}.nodeUse`, { cpu: use.cpu || '-', memory: use.memory || '-' })}</p>}
      {node.allocated.length > 0 && (
        <Table size="dense">
          <TableHead>
            <tr className="text-left text-fg-neutral-subtle">
              <th className="py-0.5 font-normal">{t(`${P}.nodeAllocCols.resource`)}</th>
              <th className="py-0.5 font-normal">{t(`${P}.nodeAllocCols.requests`)}</th>
              <th className="py-0.5 font-normal">{t(`${P}.nodeAllocCols.limits`)}</th>
            </tr>
          </TableHead>
          <TableBody divided={false}>
            {node.allocated.map((r) => (
              <tr key={r.resource} className="text-fg-neutral">
                <td className="py-0.5">{r.resource === 'cpu' ? t(`${P}.cpu`) : t(`${P}.memory`)}</td>
                <td className="py-0.5">{r.requests}</td>
                <td className="py-0.5">{r.limits}</td>
              </tr>
            ))}
          </TableBody>
        </Table>
      )}
    </div>
  )
}

export function JobPodsList({ pods }: { pods: JobPodFact[] }) {
  const { t } = useTranslation()
  if (pods.length === 0) return null
  return (
    <div data-testid="enrich-job-pods">
      <h4 className="mb-1 text-label-title text-fg-neutral-muted">{t(`${P}.jobPods`)}</h4>
      <ul className="space-y-0.5 text-xs text-fg-neutral">
        {pods.map((p) => (
          <li key={p.name} className="flex gap-2"><span className="min-w-0 break-all">{p.name}</span><span className="shrink-0 text-fg-neutral-muted">{p.status} · {t(`${P}.jobPodCols.restarts`)} {p.restarts}</span></li>
        ))}
      </ul>
    </div>
  )
}

// The log of the container before its last restart, the last lines of it. It is for reading, here, by a person who
// may read logs; it goes nowhere else (not into what the AI is shown of this window).
export function LogTail({ text, containers, chosen, onChoose }: { text: string; containers: string[]; chosen: string; onChoose: (name: string) => void }) {
  const { t } = useTranslation()
  const lines = text.split('\n').filter((l) => l !== '')
  return (
    <div data-testid="enrich-logs">
      <div className="mb-1 flex flex-wrap items-center gap-2 text-xs">
        <h4 className="font-semibold text-fg-neutral-muted">{t(`${P}.logs`)}</h4>
        {containers.length > 1 ? (
          <div className="flex items-center gap-1 text-fg-neutral-muted">
            <span>{t(`${P}.logsContainer`)}</span>
            <Select
              size="xsmall"
              placement="auto"
              className="w-48"
              value={chosen}
              onChange={onChoose}
              options={containers.map((c) => ({ value: c, label: c }))}
              ariaLabel={t(`${P}.logsContainer`)}
              testId="enrich-log-container"
            />
          </div>
        ) : <span className="text-fg-neutral-subtle">{chosen}</span>}
      </div>
      {lines.length === 0
        ? <p className="text-xs text-fg-neutral-subtle">{t(`${P}.logsNone`)}</p>
        : <Box padding="none" className="bg-bg-layer-default"><pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all p-2 font-mono text-xs text-fg-neutral">{lines.join('\n')}</pre></Box>}
      {text.replace(/\n$/, '').split('\n').length >= LOG_TAIL_LINES &&<p className="mt-1 text-xs text-fg-neutral-subtle" data-testid="enrich-logs-cut">{t(`${P}.logsCut`, { count: LOG_TAIL_LINES })}</p>}
    </div>
  )
}
