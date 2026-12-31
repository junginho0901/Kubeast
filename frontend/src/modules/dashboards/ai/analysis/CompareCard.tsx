import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ActionButton } from '@/components/ui/ActionButton'
import { Dialog } from '@/components/ui/Dialog'
import { SearchInput } from '@/components/ui/SearchInput'
import Select from '@/components/ui/Select'
import { formatTime } from '../../zoneTime'
import { formattedText } from '../../format'
import { formatValue } from '@/utils/valueFormat'
import type { AnalysisSeries } from './types'
import type { Written } from './units'
import { changeTime, useCompare, type CompareAnswer, type CompareInput, type CompareQuery, type Trends } from './useAnalysis'
import { byDistance, CHOICES, versusRest } from './versus'

// a number as the panel writes it: its unit, and as many digits as a small value needs
const num = (v: number | null | undefined, as: Written = {}): string => (typeof v === 'number' && Number.isFinite(v) ? formattedText(formatValue(v, as.unit, as.decimals)) : '-')
// the number itself, for the question's draft
const exact = (v: number): string => String(Number(v.toPrecision(12)))
const pct = (share: number): string => `${Math.round(share * 100)}%`

function QueryRows({ q, window, as }: { q: CompareQuery; window: CompareAnswer['window']; as?: Written }) {
  const { t } = useTranslation()
  if (q.skipped) return <p className="text-xs text-fg-neutral-muted" data-testid="compare-skipped">{t('dashboards.analysis.skipped', { ref: q.ref_id, count: (q.series_total ?? 0) + (q.series_more ?? 0) })}</p>
  return (
    <div className="flex flex-col gap-1" data-testid="compare-query">
      <p className="text-sm text-fg-neutral">{t('dashboards.analysis.level', { ref: q.ref_id, before: num(q.before, as), after: num(q.after, as), delta: num(q.delta, { unit: as?.unit }) })}</p>
      {(q.top ?? []).length > 0 && (
        <ul className="list-disc pl-5 text-xs text-fg-neutral">
          {(q.top ?? []).map((r) => (
            <li key={r.series} className="[overflow-wrap:anywhere]" data-testid="compare-top">{t('dashboards.analysis.mover', { series: r.series, before: num(r.before, as), after: num(r.after, as), share: pct(r.share) })}</li>
          ))}
        </ul>
      )}
      {typeof q.change_index === 'number' && <p className="text-xs text-fg-neutral" data-testid="compare-change">{t('dashboards.analysis.changeAt', { time: formatTime(new Date(changeTime(window, q.change_index) * 1000)) })}</p>}
    </div>
  )
}

// "Compare with the range before": makes the one request when it opens (the person pressed the menu item) and writes what
// the server worked out by code, no model. It changes nothing, and the question to the AI is a draft the person sends.
export function CompareCard({ input, title, writing, onAsk, onClose }: { input: CompareInput; title: string; writing?: (refId: string) => Written; onAsk?: () => void; onClose: () => void }) {
  const { t } = useTranslation()
  const c = useCompare(input)
  const { run } = c
  useEffect(() => { void run() }, [run])
  return (
    <Dialog
      size="lg"
      title={t('dashboards.analysis.compareTitle', { title, interpolation: { escapeValue: false } })}
      onClose={onClose}
      busy={c.busy}
      testId="analysis-compare"
      footer={(
        <>
          {onAsk && c.answer && <ActionButton size="small" className="hit-area-40" onClick={() => { onAsk(); onClose() }} data-testid="analysis-ask">{t('dashboards.analysis.ask')}</ActionButton>}
          <ActionButton size="small" className="hit-area-40" onClick={onClose} disabled={c.busy}>{t('common.close', { defaultValue: 'Close' })}</ActionButton>
        </>
      )}
    >
      <div className="flex flex-col gap-2">
        {c.busy && <p className="text-xs text-fg-neutral-muted" role="status">{t('dashboards.analysis.working')}</p>}
        {c.failure && <p role="alert" className="text-xs text-fg-critical" data-testid="analysis-failure">{t('dashboards.analysis.failed', { reason: c.failure })}</p>}
        {c.answer && c.answer.queries.map((q) => <QueryRows key={q.ref_id} q={q} window={c.answer!.window} as={writing?.(q.ref_id)} />)}
        {c.answer && c.answer.queries.length === 0 && <p className="text-xs text-fg-neutral-muted" data-testid="compare-none">{t('dashboards.analysis.none')}</p>}
        {c.answer && c.answer.notes.map((n) => <p key={n} className="text-xs text-fg-neutral-muted [overflow-wrap:anywhere]">{n}</p>)}
        {c.answer && <p className="text-xs text-fg-neutral-muted" data-testid="compare-reads">{t('dashboards.analysis.reads', { count: c.answer.reads })}</p>}
      </div>
    </Dialog>
  )
}

// a slope or a difference is not a number on the panel: its decimals would round a small one to 0
const perHour = (slopePerSec: number, as?: Written): string => num(slopePerSec * 3600, { unit: as?.unit })

// "Trend and outlier series": worked out here from the series the panel holds; no read, no model.
export function TrendCard({ trends, title, writing, onAsk, onClose }: { trends: Trends; title: string; writing?: (series: string) => Written; onAsk?: () => void; onClose: () => void }) {
  const { t } = useTranslation()
  const shown = trends.trends.filter((x) => x.fit >= 0.5)
  return (
    <Dialog
      size="lg"
      title={t('dashboards.analysis.trendTitle', { title, interpolation: { escapeValue: false } })}
      onClose={onClose}
      testId="analysis-trend"
      footer={(
        <>
          {onAsk && <ActionButton size="small" className="hit-area-40" onClick={() => { onAsk(); onClose() }} data-testid="analysis-ask">{t('dashboards.analysis.ask')}</ActionButton>}
          <ActionButton size="small" className="hit-area-40" onClick={onClose}>{t('common.close', { defaultValue: 'Close' })}</ActionButton>
        </>
      )}
    >
      <div className="flex flex-col gap-2">
        {shown.length === 0 && trends.outliers.length === 0 && <p className="text-xs text-fg-neutral-muted" data-testid="trend-none">{t('dashboards.analysis.trendNone')}</p>}
        {shown.length > 0 && (
          <ul className="list-disc pl-5 text-xs text-fg-neutral">
            {shown.map((x) => (
              <li key={x.series} className="[overflow-wrap:anywhere]" data-testid="trend-row">
                {x.crossesAt !== null
                  ? t('dashboards.analysis.trendCrosses', { series: x.series, slope: perHour(x.slopePerSec, writing?.(x.series)), time: formatTime(new Date(x.crossesAt * 1000)) })
                  : t('dashboards.analysis.trendRow', { series: x.series, slope: perHour(x.slopePerSec, writing?.(x.series)) })}
              </li>
            ))}
          </ul>
        )}
        {trends.outliers.length > 0 && (
          <ul className="list-disc pl-5 text-xs text-fg-neutral">
            {trends.outliers.map((o) => (
              <li key={o.series} className="[overflow-wrap:anywhere]" data-testid="outlier-row">{t(o.direction === 'high' ? 'dashboards.analysis.outlierHigh' : 'dashboards.analysis.outlierLow', { series: o.series, level: num(o.level, writing?.(o.series)) })}</li>
            ))}
          </ul>
        )}
      </div>
    </Dialog>
  )
}

// what names each series: its query, labels and name, and which one of those it is when several share them all
function identities(series: AnalysisSeries[]): string[] {
  const seen = new Map<string, number>()
  return series.map((s) => {
    const id = JSON.stringify([s.ref ?? '', s.key ?? '', s.name])
    const n = seen.get(id) ?? 0
    seen.set(id, n + 1)
    return `${id}${n}`
  })
}

// "Compare one series with the rest": worked out here from the series the panel holds; no read, no model. The question
// to the AI carries the numbers worked out here, as a draft the person sends.
export function VersusCard({ series, title, moreSeries = 0, onAsk, onClose }: { series: AnalysisSeries[]; title: string; moreSeries?: number; onAsk?: (text: string) => void; onClose: () => void }) {
  const { t } = useTranslation()
  const order = useMemo(() => byDistance(series), [series])
  const [find, setFind] = useState('')
  // held by what names the series, not by its place: a new read can put another series at that place
  const ids = useMemo(() => identities(series), [series])
  // opens on the farthest one that has a series of its unit to be compared with
  const first = order.find((i) => order.some((j) => j !== i && (series[j].unit ?? '') === (series[i].unit ?? ''))) ?? order[0] ?? 0
  const [picked, setPicked] = useState<string | null>(() => ids[first] ?? null)
  const found = order.filter((i) => series[i].name.toLowerCase().includes(find.trim().toLowerCase()))
  // the series farthest from the median when it opens, until one is picked; a pick the box no longer matches stays
  const at = picked === null ? -1 : ids.indexOf(picked)
  const index = at >= 0 ? at : first
  const listed = found.slice(0, CHOICES)
  const options = (listed.includes(index) || !series[index] ? listed : [index, ...listed]).map((i) => ({ value: String(i), label: series[i].name }))
  // a series is compared with those written in its unit: a median of bytes and percents says nothing
  const chosen = series[index]
  const peers = series.filter((s) => (s.unit ?? '') === (chosen?.unit ?? ''))
  const v = chosen ? versusRest(peers, peers.indexOf(chosen)) : null
  const otherUnits = series.length - peers.length
  const unit = chosen?.unit
  const written = (say: (x: number) => string) => v && {
    series: v.series, level: say(v.level), others: v.others, median: say(v.median), q1: say(v.q1), q3: say(v.q3), low: say(v.low), high: say(v.high),
    rank: v.rank, total: v.others + 1, above: v.above, below: v.below, compared: v.compared, gaps: v.gaps, interpolation: { escapeValue: false },
  }
  const values = written((x) => num(x, chosen))
  // the draft carries the numbers themselves, and says their unit and what was left out
  const draft = () => [
    t('dashboards.analysis.versusAsk', { ...written(exact), title }),
    unit ? t('dashboards.analysis.versusUnit', { unit, interpolation: { escapeValue: false } }) : '',
    otherUnits > 0 ? t('dashboards.analysis.versusOtherUnits', { count: otherUnits }) : '',
    moreSeries > 0 ? t('dashboards.analysis.versusMore', { count: moreSeries }) : '',
  ].filter(Boolean).join(' ')
  return (
    <Dialog
      size="lg"
      title={t('dashboards.analysis.versusTitle', { title, interpolation: { escapeValue: false } })}
      onClose={onClose}
      testId="analysis-versus"
      footer={(
        <>
          {onAsk && v && <ActionButton size="small" className="hit-area-40" onClick={() => { onAsk(draft()); onClose() }} data-testid="analysis-ask">{t('dashboards.analysis.ask')}</ActionButton>}
          <ActionButton size="small" className="hit-area-40" onClick={onClose}>{t('common.close', { defaultValue: 'Close' })}</ActionButton>
        </>
      )}
    >
      <div className="flex flex-col gap-2">
        {series.length > CHOICES && (
          <>
            <SearchInput size="small" value={find} onValueChange={setFind} aria-label={t('dashboards.analysis.versusFind')} placeholder={t('dashboards.analysis.versusFind')} data-testid="versus-find" />
            <p className="text-xs text-fg-neutral-muted" role="status" data-testid="versus-listed">{t('dashboards.analysis.versusListed', { shown: listed.length, total: found.length })}</p>
          </>
        )}
        {series.length > 1 && options.length > 0 && <Select size="small" options={options} value={String(index)} onChange={(x) => setPicked(ids[Number(x)])} ariaLabel={t('dashboards.analysis.versusPick')} label={t('dashboards.analysis.versusPick')} testId="versus-pick" wrap />}
        {!values && <p className="text-xs text-fg-neutral-muted" data-testid="versus-none">{t(!order.includes(index) ? 'dashboards.analysis.versusNoValue' : otherUnits > 0 ? 'dashboards.analysis.versusNoPeer' : 'dashboards.analysis.versusAlone')}</p>}
        {otherUnits > 0 && <p className="text-xs text-fg-neutral-muted" data-testid="versus-other-units">{t('dashboards.analysis.versusOtherUnits', { count: otherUnits })}</p>}
        {moreSeries > 0 && <p className="text-xs text-fg-neutral-muted" data-testid="versus-more">{t('dashboards.analysis.versusMore', { count: moreSeries })}</p>}
        {v && values && (
          <ul className="list-disc pl-5 text-xs text-fg-neutral [overflow-wrap:anywhere]" data-testid="versus-rows">
            <li className="text-sm text-fg-neutral">{t('dashboards.analysis.versusLevel', values)}</li>
            <li>{t('dashboards.analysis.versusSpread', values)}</li>
            <li>{t('dashboards.analysis.versusRank', values)}</li>
            {v.outlier && <li>{t(v.outlier === 'high' ? 'dashboards.analysis.outlierHigh' : 'dashboards.analysis.outlierLow', values)}</li>}
            <li>{t(v.compared > 0 ? 'dashboards.analysis.versusPoints' : 'dashboards.analysis.versusNoPoints', values)}</li>
            {v.gaps > 0 && <li>{t('dashboards.analysis.versusGaps', values)}</li>}
          </ul>
        )}
      </div>
    </Dialog>
  )
}
