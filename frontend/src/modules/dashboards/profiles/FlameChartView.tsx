import { memo, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import '../strings'
import { tokenColor } from '../format'
import { FRAME_WORDS } from '../panels/flame/frameWords'
import { nameToken } from '../panels/flame/model'
import { useDrawWidth } from '../panels/flame/useDrawWidth'
import { useRoving } from '../panels/roving'
import { formatTime, usePublishedZone } from '../zoneTime'
import { flameChartLanes, type FlameChartAnswer } from './flamechart'
import { unitText } from './model'

const W = 1000
const ROW = 18

const clip = (s: string, max: number): string => (s.length <= max ? s : max > 1 ? `${s.slice(0, max - 1)}…` : '')

// A flame chart of an answer the screen already holds: one drawing per lane over the same range, the outermost call on top. A bar is
// as wide as its time, with no least width, so that a mostly idle lane looks idle; a wide one has its name written, and every one
// says its name, start and length when focused or pointed at. `of` is the choices the answer was read with.
function FlameChartView({ answer, of }: { answer: FlameChartAnswer; of: { type: string; pod?: string; service?: string; labels?: [string, string][] | string[] } }) {
  const { t } = useTranslation()
  const lanes = useMemo(() => flameChartLanes(answer), [answer])
  const span = Math.max(1, (answer.until - answer.from) * 1e6)
  // the times are written in the page's zone, which a memoized drawing would otherwise not hear of
  const zone = usePublishedZone()
  const [box, width] = useDrawWidth(W)
  // one Tab stop for all the lanes, the arrows move among their bars
  const listed = useMemo(() => lanes.flatMap((l) => l.bars.map(() => true)), [lanes])
  const roving = useRoving(listed)
  const [picked, setPicked] = useState<{ at: number; label: string } | null>(null)
  const read = [of.type, ...(of.pod ? [`Pod ${of.pod}`] : []), ...(of.service ? [`service ${of.service}`] : []), ...(of.labels ?? []).map((l) => (Array.isArray(l) ? l.join('=') : l))].join(' · ')
  let next = 0
  return (
    <div ref={box} className="flex flex-col gap-2 text-xs" data-testid="profiles-chart" data-list-bounded="at most 200 lanes of one read">
      <p className="text-fg-neutral [overflow-wrap:anywhere]" data-testid="profiles-chart-of">{t('dashboards.profiles.chartOf', { read, from: formatTime(answer.from, zone), until: formatTime(answer.until, zone) })}</p>
      {answer.trimmed && <p className="text-fg-neutral-muted" data-testid="profiles-chart-trimmed">{t('dashboards.profiles.chartTrimmed')}</p>}
      {answer.namespaceUnknown && <p className="text-fg-neutral-muted" data-testid="profiles-chart-namespace-unknown">{t('dashboards.profiles.chartNamespaceUnknown')}</p>}
      {answer.lanesCut > 0 && <p className="text-fg-neutral-muted" data-testid="profiles-chart-lanes-cut">{t('dashboards.profiles.chartLanesCut', { count: answer.lanesCut })}</p>}
      {answer.barsCut > 0 && <p className="text-fg-neutral-muted" data-testid="profiles-chart-bars-cut">{t('dashboards.profiles.chartBarsCut', { count: answer.barsCut })}</p>}
      {(answer.barsOutside ?? 0) > 0 && <p className="text-fg-neutral-muted" data-testid="profiles-chart-bars-outside">{t('dashboards.profiles.chartBarsOutside', { count: answer.barsOutside })}</p>}
      {lanes.map((lane) => (
        <div key={lane.name} className="flex flex-col gap-1" data-testid="profiles-chart-lane">
          <span className="font-semibold text-fg-neutral [overflow-wrap:anywhere]">{lane.name}</span>
          <span className="text-fg-neutral-muted">{t('dashboards.profiles.chartBarCount', { count: lane.bars.length })}</span>
          <svg viewBox={`0 0 ${width} ${Math.max(1, lane.depths) * ROW}`} width="100%" height={Math.max(1, lane.depths) * ROW} preserveAspectRatio="none" role="group" aria-label={t('dashboards.profiles.chartLane', { lane: lane.name, count: lane.bars.length })}>
            {lane.bars.map((b, i) => {
              const at = next++
              const w = (b.length / span) * width
              const label = t('dashboards.profiles.chartBar', { name: b.name, start: unitText(b.start, answer.units), length: unitText(b.length, answer.units) })
              return (
                <g key={i} transform={`translate(${(b.start / span) * width},${b.depth * ROW})`} role="img" aria-label={label} tabIndex={roving.tabIndex(at)} ref={roving.ref(at)}
                  onFocus={() => { roving.onFocus(at)(); setPicked({ at, label }) }} onKeyDown={roving.onKey(at, () => setPicked({ at, label }))}>
                  <rect width={w} height={ROW - 1} fill={tokenColor(nameToken(b.name))} fillOpacity={0.85} stroke={picked?.at === at ? 'currentColor' : undefined} />
                  {w > 40 && <text x={3} y={ROW - 5} fontSize={12} {...FRAME_WORDS} className="pointer-events-none">{clip(b.name, Math.floor(w / 7))}</text>}
                  <title>{label}</title>
                </g>
              )
            })}
          </svg>
        </div>
      ))}
      <div className="flex justify-between text-fg-neutral-muted tabular-nums" data-testid="profiles-chart-axis">
        <span>{formatTime(answer.from, zone)}</span>
        <span>{formatTime((answer.from + answer.until) / 2, zone)}</span>
        <span>{formatTime(answer.until, zone)}</span>
      </div>
      {picked && <p role="status" className="text-fg-neutral [overflow-wrap:anywhere]" data-testid="profiles-chart-picked">{picked.label}</p>}
    </div>
  )
}

export default memo(FlameChartView)
