import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'

import '../strings'
import { tokenColor } from '../format'
import { nameToken } from '../panels/flame/model'
import { flameChartLanes, type FlameChartAnswer } from './flamechart'
import { unitText } from './model'

const W = 1000
const ROW = 16

// A flame chart of an answer the screen already holds: one drawing per lane over the same range, the outermost call on top. Each bar
// names its function and length when pointed at.
export default function FlameChartView({ answer }: { answer: FlameChartAnswer }) {
  const { t } = useTranslation()
  const lanes = useMemo(() => flameChartLanes(answer), [answer])
  const span = Math.max(1, (answer.until - answer.from) * 1e6)
  return (
    <div className="flex flex-col gap-2 text-xs" data-testid="profiles-chart" data-list-bounded="at most 200 lanes of one read">
      {answer.namespaceUnknown && <p className="text-fg-neutral-muted" data-testid="profiles-chart-namespace-unknown">{t('dashboards.profiles.chartNamespaceUnknown')}</p>}
      {answer.lanesCut > 0 && <p className="text-fg-neutral-muted" data-testid="profiles-chart-lanes-cut">{t('dashboards.profiles.chartLanesCut', { count: answer.lanesCut })}</p>}
      {answer.barsCut > 0 && <p className="text-fg-neutral-muted" data-testid="profiles-chart-bars-cut">{t('dashboards.profiles.chartBarsCut', { count: answer.barsCut })}</p>}
      {lanes.map((lane) => (
        <div key={lane.name} className="flex flex-col gap-1" data-testid="profiles-chart-lane">
          <span className="font-semibold text-fg-neutral [overflow-wrap:anywhere]">{lane.name}</span>
          <svg viewBox={`0 0 ${W} ${Math.max(1, lane.depths) * ROW}`} width="100%" height={Math.max(1, lane.depths) * ROW} preserveAspectRatio="none" role="img" aria-label={t('dashboards.profiles.chartLane', { lane: lane.name, count: lane.bars.length })}>
            {lane.bars.map((b) => (
              <rect key={`${b.depth}:${b.start}`} x={(b.start / span) * W} y={b.depth * ROW} width={Math.max(0.5, (b.length / span) * W)} height={ROW - 1} fill={tokenColor(nameToken(b.name))}>
                <title>{`${b.name} · ${unitText(b.length, answer.units)}`}</title>
              </rect>
            ))}
          </svg>
        </div>
      ))}
    </div>
  )
}
