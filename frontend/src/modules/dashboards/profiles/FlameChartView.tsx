import { memo, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ActionButton } from '@/components/ui/ActionButton'

import '../strings'
import { tokenColor } from '../format'
import { FRAME_WORDS } from '../panels/flame/frameWords'
import { nameToken } from '../panels/flame/model'
import { useDrawWidth } from '../panels/flame/useDrawWidth'
import { useRoving } from '../panels/roving'
import { formatTime, usePublishedZone } from '../zoneTime'
import { flameChartLanes, flameChartStep, type FlameChartAnswer } from './flamechart'
import { unitText } from './model'

const W = 1000
const ROW = 18

const clip = (s: string, max: number): string => (s.length <= max ? s : max > 1 ? `${s.slice(0, max - 1)}…` : '')

// A flame chart of an answer the screen already holds: one drawing per lane over the same range, the outermost call on top. A bar is
// as wide as its time, with no least width, so that a mostly idle lane looks idle; a wide one has its name written, and every one
// says its name, start and length when focused or pointed at. `of` is the choices the answer was read with.
// An answer in steps has a gray box for every step of a lane, so that a bar is read against its step, not as a moment; a bar there says
// its time within the step, and `onStep` reads the picked bar's step alone.
function FlameChartView({ answer, of, onStep }: { answer: FlameChartAnswer; of: { type: string; pod?: string; service?: string; labels?: [string, string][] | string[] }; onStep?: (win: { fromMs: number; toMs: number }) => void }) {
  const { t } = useTranslation()
  const lanes = useMemo(() => flameChartLanes(answer), [answer])
  const span = Math.max(1, (answer.until - answer.from) * 1e6)
  // the times are written in the page's zone, which a memoized drawing would otherwise not hear of
  const zone = usePublishedZone()
  const [box, width] = useDrawWidth(W)
  // one Tab stop for all the lanes, the arrows move among their bars
  const listed = useMemo(() => lanes.flatMap((l) => l.bars.map(() => true)), [lanes])
  const roving = useRoving(listed)
  // samples that overlap in time, or run past the range, add up to more than their step holds; a twentieth over is let be
  const over = (start: number, length: number) => {
    const step = flameChartStep(answer, start)
    return length > (step.toMs - step.fromMs) * 1.05e6
  }
  const anyOver = !!answer.stepMs && answer.bars.some((b) => over(b[2], b[3]))
  const [picked, setPicked] = useState<{ at: number; label: string; step?: { fromMs: number; toMs: number } } | null>(null)
  const stepSeconds = (answer.stepMs ?? 0) / 1000
  // each step's start written once, not once a bar
  const stepTimes = useMemo(() => new Map(Array.from({ length: answer.stepMs ? Math.ceil((answer.until - answer.from) / answer.stepMs) : 0 }, (_, k) => {
    const at = answer.from + k * (answer.stepMs as number)
    return [at, formatTime(at, zone)]
  })), [answer, zone])
  // one path for all the boxes of a lane, a hair apart
  const boxes = useMemo(() => [...stepTimes.keys()].map((at) => {
    const x = (((at - answer.from) * 1e6) / span) * width
    const w = ((Math.min(answer.stepMs as number, answer.until - at) * 1e6) / span) * width
    return `M${x},0h${w - Math.min(1, w / 4)}v${ROW - 1}H${x}z`
  }).join(''), [stepTimes, answer, span, width])
  const read = [of.type, ...(of.pod ? [`Pod ${of.pod}`] : []), ...(of.service ? [`service ${of.service}`] : []), ...(of.labels ?? []).map((l) => (Array.isArray(l) ? l.join('=') : l))].join(' · ')
  let next = 0
  return (
    <div ref={box} className="flex flex-col gap-2 text-xs" data-testid="profiles-chart" data-list-bounded="at most 200 lanes of one read">
      <p className="text-fg-neutral [overflow-wrap:anywhere]" data-testid="profiles-chart-of">{t('dashboards.profiles.chartOf', { read, from: formatTime(answer.from, zone), until: formatTime(answer.until, zone) })}</p>
      {answer.trimmed && <p className="text-fg-neutral-muted" data-testid="profiles-chart-trimmed">{t('dashboards.profiles.chartTrimmed')}</p>}
      {answer.namespaceUnknown && <p className="text-fg-neutral-muted" data-testid="profiles-chart-namespace-unknown">{t('dashboards.profiles.chartNamespaceUnknown')}</p>}
      {answer.lanesCut > 0 && <p className="text-fg-neutral-muted" data-testid="profiles-chart-lanes-cut">{t('dashboards.profiles.chartLanesCut', { count: answer.lanesCut })}</p>}
      {answer.stepMs && <p className="text-fg-neutral-muted" data-testid="profiles-chart-steps-note">{t('dashboards.profiles.chartSteps', { seconds: stepSeconds })}</p>}
      {anyOver && <p className="text-fg-neutral-muted" data-testid="profiles-chart-step-over">{t('dashboards.profiles.chartStepOver')}</p>}
      {(answer.levelsCut ?? 0) > 0 && <p className="text-fg-neutral-muted" data-testid="profiles-chart-levels-cut">{t('dashboards.profiles.chartLevelsCut', { count: answer.levelsCut })}</p>}
      {answer.barsCut > 0 && !answer.stepMs && <p className="text-fg-neutral-muted" data-testid="profiles-chart-bars-cut">{t('dashboards.profiles.chartBarsCut', { count: answer.barsCut })}</p>}
      {(answer.barsOutside ?? 0) > 0 && <p className="text-fg-neutral-muted" data-testid="profiles-chart-bars-outside">{t('dashboards.profiles.chartBarsOutside', { count: answer.barsOutside })}</p>}
      {lanes.map((lane) => (
        <div key={lane.name} className="flex flex-col gap-1" data-testid="profiles-chart-lane">
          <span className="font-semibold text-fg-neutral [overflow-wrap:anywhere]">{lane.name}</span>
          <span className="text-fg-neutral-muted">{t('dashboards.profiles.chartBarCount', { count: lane.bars.length })}</span>
          <svg viewBox={`0 0 ${width} ${Math.max(1, lane.depths) * ROW}`} width="100%" height={Math.max(1, lane.depths) * ROW} preserveAspectRatio="none" role="group" aria-label={t('dashboards.profiles.chartLane', { lane: lane.name, count: lane.bars.length })}>
            {boxes && <path d={boxes} className="text-fg-neutral" fill="currentColor" fillOpacity={0.15} aria-hidden="true" />}
            {lane.bars.map((b, i) => {
              const at = next++
              const w = (b.length / span) * width
              const step = answer.stepMs ? flameChartStep(answer, b.start) : undefined
              const label = step
                ? t(over(b.start, b.length) ? 'dashboards.profiles.chartStepBarOver' : 'dashboards.profiles.chartStepBar', { name: b.name, length: unitText(b.length, answer.units), seconds: (step.toMs - step.fromMs) / 1000, from: stepTimes.get(step.fromMs) })
                : t('dashboards.profiles.chartBar', { name: b.name, start: unitText(b.start, answer.units), length: unitText(b.length, answer.units) })
              return (
                <g key={i} transform={`translate(${(b.start / span) * width},${b.depth * ROW})`} role="img" aria-label={label} tabIndex={roving.tabIndex(at)} ref={roving.ref(at)}
                  onFocus={() => { roving.onFocus(at)(); setPicked({ at, label, step }) }} onKeyDown={roving.onKey(at, () => setPicked({ at, label, step }))}>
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
      {picked && (
        <div className="flex flex-wrap items-center gap-2">
          <p role="status" className="min-w-0 text-fg-neutral [overflow-wrap:anywhere]" data-testid="profiles-chart-picked">{picked.label}</p>
          {picked.step && onStep && (
            <ActionButton size="small" onClick={() => onStep(picked.step!)} data-testid="profiles-chart-read-step">
              {t('dashboards.profiles.chartReadStep', { from: stepTimes.get(picked.step.fromMs), until: formatTime(picked.step.toMs, zone) })}
            </ActionButton>
          )}
        </div>
      )}
    </div>
  )
}

export default memo(FlameChartView)
