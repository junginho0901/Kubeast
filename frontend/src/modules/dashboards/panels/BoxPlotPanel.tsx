import { useTranslation } from 'react-i18next'

import { displayValue, tokenColor } from '../format'
import { fieldFor, type PanelProps } from './common'
import { boxesOf, scaleOf } from './boxplot'
import { SelfNote } from './selfRead'

const LABEL_W = 170
const PLOT_W = 410
const ROW_H = 28
const BOX_H = 14

// A box plot panel: one horizontal box a series on one shared scale, from the values the panel's queries read over the
// range — the box is the quartiles with the median across it, the whiskers the furthest values within 1.5 boxes, the
// points the values beyond them. It asks for nothing of its own. Each row also writes its numbers in a list for a screen reader.
export default function BoxPlotPanel({ panel, result }: PanelProps) {
  const { t } = useTranslation()
  const { boxes, left } = boxesOf(result.frames)
  if (boxes.length === 0) return <SelfNote tone="quiet" text={panel.fieldDefaults?.noValue || t('dashboards.boxplot.none')} testId="boxplot-none" />
  const fields = boxes.map((b, i) => fieldFor(panel, result.frames.find((f) => f.name === b.name) ?? result.frames[i], i))
  const lo = Math.min(...boxes.map((b) => Math.min(b.min, ...b.outliers)))
  const hi = Math.max(...boxes.map((b) => Math.max(b.max, ...b.outliers)))
  const show = (v: number, i: number) => displayValue(v, fields[i], panel.fieldDefaults?.noValue).text
  const x = (v: number) => LABEL_W + scaleOf(v, lo, hi, PLOT_W)
  return (
    <div className="flex h-full min-h-0 flex-col gap-1" data-testid="boxplot-panel" data-boxes={boxes.length}>
      <div className="min-h-0 flex-1 overflow-auto">
        <svg role="img" aria-label={t('dashboards.boxplot.summary', { count: boxes.length })} viewBox={`0 0 ${LABEL_W + PLOT_W + 10} ${boxes.length * ROW_H + 18}`} preserveAspectRatio="xMinYMin meet" className="w-full" data-testid="boxplot-svg">
          {boxes.map((b, i) => {
            const y = i * ROW_H + ROW_H / 2
            return (
              <g key={`${b.name}-${i}`} data-testid="boxplot-box" data-median={b.median}>
                <text x={0} y={y + 3} fontSize={11} className="fill-fg-neutral-muted">{b.name.length > 26 ? `${b.name.slice(0, 14)}…${b.name.slice(-11)}` : b.name}<title>{b.name}</title></text>
                <line x1={x(b.whiskerLow)} x2={x(b.whiskerHigh)} y1={y} y2={y} stroke={tokenColor(fields[i].token)} strokeWidth={1.5} />
                <line x1={x(b.whiskerLow)} x2={x(b.whiskerLow)} y1={y - 4} y2={y + 4} stroke="currentColor" className="text-fg-neutral-muted" />
                <line x1={x(b.whiskerHigh)} x2={x(b.whiskerHigh)} y1={y - 4} y2={y + 4} stroke="currentColor" className="text-fg-neutral-muted" />
                <rect x={x(b.q1)} y={y - BOX_H / 2} width={Math.max(1, x(b.q3) - x(b.q1))} height={BOX_H} rx={4} className="fill-bg-neutral-weak stroke-fg-neutral-muted" />
                <line x1={x(b.median)} x2={x(b.median)} y1={y - BOX_H / 2} y2={y + BOX_H / 2} strokeWidth={2.5} className="stroke-fg-neutral" />
                {b.outliers.map((o, k) => <circle key={k} cx={x(o)} cy={y} r={2.5} className="fill-none stroke-fg-neutral-muted" data-testid="boxplot-outlier" />)}
              </g>
            )
          })}
          <text x={LABEL_W} y={boxes.length * ROW_H + 12} fontSize={11} className="fill-fg-neutral-muted">{show(lo, 0)}</text>
          <text x={LABEL_W + PLOT_W} y={boxes.length * ROW_H + 12} fontSize={11} textAnchor="end" className="fill-fg-neutral-muted">{show(hi, 0)}</text>
        </svg>
      </div>
      <ul className="sr-only" data-testid="boxplot-rows">
        {boxes.map((b, i) => <li key={`${b.name}-${i}`}>{t('dashboards.boxplot.row', { name: b.name, min: show(b.min, i), q1: show(b.q1, i), median: show(b.median, i), q3: show(b.q3, i), max: show(b.max, i), count: b.count })}</li>)}
      </ul>
      {left > 0 && <p className="text-xs text-fg-neutral-muted" data-testid="boxplot-more">{t('dashboards.boxplot.more', { count: left })}</p>}
    </div>
  )
}
