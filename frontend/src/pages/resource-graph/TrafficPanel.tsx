import type { RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { ActionButton } from '@/components/ui/ActionButton'
import { IconButton } from '@/components/ui/IconButton'
import PanelFrame from '@/components/ui/PanelFrame'
import { X } from '@/components/ui/icons'
import { usePanelEscape } from '@/hooks/useDismiss'
import { modalOpen } from '@/hooks/useModalStack'
import type { TrafficEnd, TrafficLine, TrafficResult } from '@/services/api'
import { endLabel } from '@/components/resource-detail/netflowText'
import { formatTime } from '@/utils/time'
import { checkFor, endText, lineState, lineText, openableEnd, type LineCheck } from './traffic'

// The window a traffic line opens on the right: its ends, what was counted, the ports, the drop reasons and the
// policies that denied it, and (recent flows) its latest connections — with the NetworkPolicy check for a
// dropped line and the ends' drawers, whose "Recent flows" read more. Escape closes it and gives the focus back to the
// line (`opener`), unless the check window or an end's drawer is open over it: that one takes the key. Its X gives the
// focus back to the line too, and the page puts the focus on its title (`titleRef`) when Enter on a line opened it.

export function TrafficPanel({ line, result, opener, titleRef, onClose, onWhy, onOpen }: {
  line: TrafficLine
  result: TrafficResult
  opener: RefObject<{ focus(): void } | null>
  titleRef?: RefObject<HTMLHeadingElement | null>
  onClose: () => void
  onWhy: (c: LineCheck) => void
  onOpen: (e: TrafficEnd) => void
}) {
  const { t } = useTranslation()
  usePanelEscape(true, opener, onClose, modalOpen)
  const closeToLine = () => {
    onClose()
    opener.current?.focus()
  }
  const tr = (key: string, fallback: string, options?: Record<string, unknown>) => t(key, { defaultValue: fallback, ...options })
  const state = lineState(line)
  const check = checkFor(line)
  const relay = result.source === 'relay'
  const win = relay ? result.since ?? '' : result.range ?? ''
  const end = (e: TrafficEnd) => (
    <span className="min-w-0">
      {e.kind && <span className="text-fg-neutral-muted mr-1">{e.kind}</span>}
      <span className="font-mono text-fg-neutral break-all">{endText(e)}</span>
    </span>
  )
  return (
    <PanelFrame place="float" className="absolute! top-3! right-3! bottom-3! z-20! w-[360px]! max-w-[calc(100%-24px)]! overflow-y-auto p-4 text-sm break-words" data-testid="traffic-panel">
      <div className="flex items-start justify-between gap-2 mb-2">
        <h2 ref={titleRef} tabIndex={-1} className="rounded-md text-section-title text-fg-neutral focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stroke-focus-ring" data-testid="traffic-panel-title">
          {tr('resourceGraph.traffic.panelTitle', 'Traffic')}
        </h2>
        <IconButton onClick={closeToLine} hitArea aria-label={tr('common.close', 'Close')} data-testid="traffic-panel-close" icon={<X className="h-4 w-4" />} />
      </div>
      <div className="space-y-1 mb-3">
        <div className="flex gap-1.5"><span className="text-fg-neutral-subtle w-10 shrink-0">{tr('resourceGraph.traffic.from', 'From')}</span>{end(line.from)}</div>
        <div className="flex gap-1.5"><span className="text-fg-neutral-subtle w-10 shrink-0">{tr('resourceGraph.traffic.to', 'To')}</span>{end(line.to)}</div>
      </div>
      <p className="mb-2" style={{ color: lineText[state] }} data-testid="traffic-panel-counts">
        {relay
          ? tr('resourceGraph.traffic.countsRelay', '{{allowed}} flows allowed · {{dropped}} dropped in the last {{w}}', { allowed: line.allowed, dropped: line.dropped, w: win })
          : tr('resourceGraph.traffic.countsMetrics', '{{allowed}} TCP connections opened · {{dropped}} packets dropped in the last {{w}}', { allowed: line.allowed, dropped: line.dropped, w: win })}
      </p>
      {(line.ports?.length ?? 0) > 0 && (
        <p className="mb-2 text-fg-neutral"><span className="text-fg-neutral-subtle">{tr('resourceGraph.traffic.ports', 'Ports')}: </span>
          <span className="font-mono" data-testid="traffic-panel-ports">{line.ports!.map((p) => `${p.protocol ?? ''} ${p.port ?? ''}`.trim()).join(', ')}</span>
        </p>
      )}
      {(line.reasons?.length ?? 0) > 0 && (
        <div className="mb-2">
          <div className="text-fg-neutral-subtle">{tr('resourceGraph.traffic.reasons', 'Drop reasons')}</div>
          <ul className="ml-3 list-disc list-inside text-fg-neutral" data-testid="traffic-panel-reasons">
            {line.reasons!.map((r) => <li key={r.reason}><span className="font-mono">{r.reason || '-'}</span> {r.count}</li>)}
          </ul>
        </div>
      )}
      {(line.denied_by?.length ?? 0) > 0 && (
        <p className="mb-2 text-fg-neutral"><span className="text-fg-neutral-subtle">{tr('resourceGraph.traffic.deniedBy', 'Denied by')}: </span>
          <span className="font-mono">{line.denied_by!.map((p) => (p.namespace ? `${p.namespace}/${p.name}` : p.name)).join(', ')}</span>
        </p>
      )}
      {line.last && <p className="mb-2 text-fg-neutral-muted">{tr('resourceGraph.traffic.last', 'Last seen {{time}}', { time: formatTime(line.last) })}</p>}
      <div className="flex flex-wrap gap-2 mb-3">
        {check && (
          <ActionButton variant="criticalWeak" size="xsmall" onClick={() => onWhy(check)} data-testid="traffic-panel-why">
            {tr('netdrops.why', 'Why?')}
          </ActionButton>
        )}
        {[line.from, line.to].filter(openableEnd).map((e) => (
          <ActionButton key={`${e.kind}/${e.namespace}/${e.name}`} size="xsmall" onClick={() => onOpen(e)} className="max-w-full whitespace-normal text-left break-all" data-testid="traffic-panel-open">
            {tr('resourceGraph.traffic.open', 'Open {{name}}', { name: e.name })}
          </ActionButton>
        ))}
      </div>
      {relay && (line.connections?.length ?? 0) > 0 && (
        <div>
          <div className="text-fg-neutral-subtle mb-1">{tr('resourceGraph.traffic.connections', 'Latest connections')}</div>
          <ul className="divide-y divide-stroke-neutral-muted text-xs" data-testid="traffic-panel-connections">
            {line.connections!.map((g, i) => (
              <li key={i} className="py-2">
                <div className="font-mono text-fg-neutral break-all">{endLabel(g.source, '')} → {endLabel(g.destination, '')}{g.destination.port ? `:${g.destination.port}` : ''}</div>
                <div className="text-fg-neutral-muted">
                  <span className={g.verdict === 'DROPPED' ? 'text-fg-critical-contrast' : g.verdict === 'AUDIT' ? 'text-fg-warning-contrast' : 'text-fg-positive-contrast'}>{g.verdict}</span>
                  {g.drop_reason ? ` ${g.drop_reason}` : ''} · {tr('resourceGraph.traffic.flowsCount', '{{n}} flows', { n: g.count + g.replies, count: g.count + g.replies })} · {formatTime(g.last)}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className="mt-3 text-xs text-fg-neutral-subtle">
        {!relay
          ? tr('resourceGraph.traffic.aboutMetrics', "From the Hubble metrics in the cluster's Prometheus: TCP connections opened (SYN) and dropped packets. UDP traffic such as DNS is not counted.")
          : result.provider === 'calico'
            ? tr('resourceGraph.traffic.aboutCalico', "From Calico's Whisker: the flows Calico's Goldmane aggregated, read once and counted in packets. Each end's drawer shows its recent flows.")
            : tr('resourceGraph.traffic.aboutRelay', "From the cluster's Hubble Relay: the latest flows it keeps, read once. Each end's drawer shows its recent flows.")}
      </p>
    </PanelFrame>
  )
}
