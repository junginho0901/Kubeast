import { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, Clock } from 'lucide-react'

import CustomDropdown from '@/components/CustomDropdown'
import { useDismiss } from '@/hooks/useDismiss'
import { useRangeLabel } from './useRangeLabel'
import { utcOffsetSec } from './layout'
import { QUICK_RANGES, calendarRanges, loadRecent, offsetText, rangeProblem, saveRecent, withRecent, zoneChoices, type RangeText, type TimeOptions } from './timeRange'
import { absoluteText, fieldText, instantOfText, isNaiveTime, zoneLabel } from './zoneTime'

interface Props {
  range: RangeText
  // the time zone the view draws in ('' is the dashboard's own, browser or utc as chosen)
  timezone: string
  ownTimezone?: string
  // the viewer's own zone (Account), offered as one more choice
  myTimezone?: string
  nowMs: number
  // the week start and the fiscal year the typed times read
  timeOpts?: TimeOptions
  onRange: (range: RangeText) => void
  onTimezone: (zone: string) => void
}

// The time range of the view as Grafana's picker has it: quick ranges, the two times typed (relative or absolute),
// the ranges used before in this browser and the time zone. A press on a quick range or Apply changes the address
// (from, to), which is the one thing that reads again; typing reads nothing.
export default function TimeRangePicker({ range, timezone, ownTimezone, myTimezone, nowMs, timeOpts, onRange, onTimezone }: Props) {
  const { t } = useTranslation()
  const label = useRangeLabel(timezone)
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const popupId = useId()
  // the fields show a moment as the zone's clock does; what is typed there is that clock's time
  const [from, setFrom] = useState(() => fieldText(range.from, timezone))
  const [to, setTo] = useState(() => fieldText(range.to, timezone))
  const [recent, setRecent] = useState<RangeText[]>(() => loadRecent())
  useDismiss(open, box, setOpen)
  useEffect(() => {
    setFrom(fieldText(range.from, timezone))
    setTo(fieldText(range.to, timezone))
  }, [range.from, range.to, timezone])
  // what Apply takes: a field left as shown keeps its own text (and so its moment, the later of a doubled hour too); a
  // typed date and time becomes the moment it names in the zone, so it means the same wherever it is read
  const taken = (typed: string, held: string) => (typed === fieldText(held, timezone) ? held : absoluteText(typed.trim(), timezone))
  const next = { from: taken(from, range.from), to: taken(to, range.to) }
  const skips = (typed: string, held: string) => typed !== fieldText(held, timezone) && isNaiveTime(typed) && instantOfText(typed, timezone) === null
  const skipped = open && (skips(from, range.from) || skips(to, range.to))
  const problem = !open ? null : skipped ? 'skipped' : rangeProblem(next, nowMs, timezone, timeOpts)
  const pick = (next: RangeText) => {
    // another tab, or another person signed in meanwhile, may have written since the list was read
    const held = loadRecent()
    const kept = withRecent(held, next)
    if (kept !== held) {
      setRecent(kept)
      saveRecent(kept)
    }
    onRange(next)
    setOpen(false)
  }
  const known = zoneChoices(ownTimezone)
  const zones = [
    ...known.map((z) => ({ value: z, label: zoneLabel(z, nowMs, t('dashboards.view.zoneBrowser')) })),
    ...(myTimezone && !known.includes(myTimezone) ? [{ value: myTimezone, label: `${t('dashboards.view.zoneMine', 'My time zone')} (${myTimezone})` }] : []),
  ]
  // the offset of the zone the view draws in, shown only when it is not the browser's
  const zoneOffset = utcOffsetSec(timezone, nowMs)
  const offsetShown = zoneOffset !== utcOffsetSec('browser', nowMs) ? offsetText(zoneOffset) : ''
  return (
    // not positioned itself: the window opens under the whole head (the view's, which is), right-aligned, so it covers
    // neither the title nor the line under it
    <div ref={box}>
      <button
        type="button"
        aria-label={`${t('dashboards.view.timeRange')}: ${label(range)}${offsetShown ? ` ${offsetShown}` : ''}`}
        aria-expanded={open}
        aria-controls={popupId}
        onClick={() => setOpen((o) => !o)}
        className="flex h-8 items-center gap-1.5 rounded-lg border border-control bg-slate-800 px-2.5 text-xs text-ink hover:bg-slate-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-400"
        data-testid="dashboard-time-range"
      >
        <Clock aria-hidden className="h-3.5 w-3.5 shrink-0 text-slate-400" />
        <span className="truncate">{label(range)}</span>
        {offsetShown && <span className="shrink-0 text-slate-400" data-testid="dashboard-time-offset">{offsetShown}</span>}
        <ChevronDown aria-hidden className="h-3.5 w-3.5 shrink-0 text-slate-400" />
      </button>
      {open && (
        <div id={popupId} role="dialog" aria-label={t('dashboards.view.timeRange')} className="absolute right-0 top-full z-30 mt-1 grid w-[34rem] max-w-[90vw] grid-cols-[1fr_11rem] rounded-lg border border-control bg-slate-800 shadow-xl" data-testid="dashboard-time-popover">
          <div className="flex min-w-0 flex-col gap-3 border-r border-hairline p-3">
            <p className="text-xs font-semibold text-slate-400">{t('dashboards.view.absolute')}</p>
            <label className="flex flex-col gap-1 text-xs text-slate-400">
              {t('dashboards.view.from')}
              <input
                value={from}
                onChange={(e) => setFrom(e.target.value)}
                aria-invalid={problem === 'from' || (skipped && skips(from, range.from))}
                className="h-8 rounded-lg border border-control bg-slate-900 px-2.5 font-mono text-xs text-ink focus:outline-hidden focus:ring-2 focus:ring-primary-500"
                data-testid="dashboard-time-from"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs text-slate-400">
              {t('dashboards.view.to')}
              <input
                value={to}
                onChange={(e) => setTo(e.target.value)}
                aria-invalid={problem === 'to' || problem === 'order' || (skipped && skips(to, range.to))}
                className="h-8 rounded-lg border border-control bg-slate-900 px-2.5 font-mono text-xs text-ink focus:outline-hidden focus:ring-2 focus:ring-primary-500"
                data-testid="dashboard-time-to"
              />
            </label>
            <p className="min-h-4 text-xs text-notice-text-failed" role="status" data-testid="dashboard-time-problem">{problem ? t(`dashboards.view.problem.${problem}`, { zone: zoneLabel(timezone, nowMs, t('dashboards.view.zoneBrowser')) }) : ''}</p>
            <button type="button" className="btn btn-secondary w-fit" disabled={problem !== null} onClick={() => pick(next)} data-testid="dashboard-time-apply">
              {t('dashboards.view.apply')}
            </button>
            {recent.length > 0 && (
              <div className="flex flex-col gap-1">
                <p className="text-xs font-semibold text-slate-400">{t('dashboards.view.recent')}</p>
                <ul className="flex flex-col">
                  {recent.map((r) => (
                    <li key={`${r.from}|${r.to}`}>
                      <button type="button" className="w-full min-h-6 truncate rounded-md px-2 py-1 text-left text-xs text-ink hover:bg-slate-700 focus-visible:outline-2 focus-visible:outline-primary-400" onClick={() => pick({ from: absoluteText(r.from, 'browser'), to: absoluteText(r.to, 'browser') })} data-testid="dashboard-time-recent">
                        {label(r)}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <div className="flex flex-col gap-1">
              <p className="text-xs font-semibold text-slate-400">{t('dashboards.view.zone')}</p>
              <CustomDropdown size="sm" options={zones} value={timezone || 'browser'} onChange={onTimezone} ariaLabel={t('dashboards.view.zone')} testId="dashboard-time-zone" />
            </div>
          </div>
          <ul className="flex max-h-80 flex-col overflow-y-auto p-1.5" aria-label={t('dashboards.view.quick')}>
            {[...calendarRanges(timeOpts?.fiscalYearStartMonth).map((q) => ({ ...q, cal: true })), ...QUICK_RANGES.map((q) => ({ ...q, cal: false }))].map((q) => {
              const on = q.from === range.from && q.to === range.to
              return (
                <li key={q.key}>
                  <button
                    type="button"
                    aria-pressed={on}
                    className="flex min-h-7 w-full items-center rounded-md px-2 py-1 text-left text-xs text-ink hover:bg-slate-700 aria-pressed:bg-slate-700 aria-pressed:ring-1 aria-pressed:ring-inset aria-pressed:ring-primary-400 focus-visible:outline-2 focus-visible:outline-primary-400"
                    onClick={() => pick({ from: q.from, to: q.to })}
                    data-testid={q.cal ? `dashboard-calendar-${q.key}` : `dashboard-quick-${q.key}`}
                  >
                    {q.cal ? t(`dashboards.view.calendar.${q.key}`) : t('dashboards.view.last', { span: q.key })}
                  </button>
                </li>
              )
            })}
          </ul>
        </div>
      )}
    </div>
  )
}
