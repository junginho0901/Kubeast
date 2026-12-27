import { useEffect, useId, useRef, useState } from 'react'
import { ActionButton } from '@/components/ui/ActionButton'
import { Field } from '@/components/ui/Field'
import { TextField } from '@/components/ui/TextField'
import Select from '@/components/ui/Select'
import { PickerRow } from '@/components/ui/PickerList'
import Popover from '@/components/ui/Popover'
import { useTranslation } from 'react-i18next'
import { ChevronDown, Clock } from '@/components/ui/icons'

import { useRangeLabel } from './useRangeLabel'
import { utcOffsetSec } from './layout'
import { QUICK_RANGES, calendarRanges, loadRecent, offsetText, rangeProblem, saveRecent, withRecent, zoneChoices, type RangeText, type TimeOptions } from './timeRange'
import { absoluteText, fieldText, instantOfText, isNaiveTime, zoneLabel } from './zoneTime'
import { ListHeader } from '@/components/ui/ListHeader'
import ScrollFog from '@/components/ui/ScrollFog'
import { headClass } from './toolbarSizes'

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
  const button = useRef<HTMLButtonElement>(null)
  const popupId = useId()
  // the fields show a moment as the zone's clock does; what is typed there is that clock's time
  const [from, setFrom] = useState(() => fieldText(range.from, timezone))
  const [to, setTo] = useState(() => fieldText(range.to, timezone))
  const [recent, setRecent] = useState<RangeText[]>(() => loadRecent())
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
    <div className="min-w-0 max-w-full">
      <ActionButton
        ref={button}
        size="small"
        className={`${headClass} max-w-full`}
        aria-label={`${t('dashboards.view.timeRange')}: ${label(range)}${offsetShown ? ` ${offsetShown}` : ''}`}
        aria-expanded={open}
        aria-controls={popupId}
        onClick={() => setOpen((o) => !o)}
        data-testid="dashboard-time-range"
      >
        <Clock aria-hidden className="h-3.5 w-3.5 shrink-0 text-fg-neutral-muted" />
        <span className="truncate">{label(range)}</span>
        {offsetShown && <span className="shrink-0 text-fg-neutral-muted" data-testid="dashboard-time-offset">{offsetShown}</span>}
        <ChevronDown aria-hidden className="h-3.5 w-3.5 shrink-0 text-fg-neutral-muted" />
      </ActionButton>
      {open && (
        <Popover anchorRef={button} onClose={() => setOpen(false)} align="end" aria-label={t('dashboards.view.timeRange')} className="w-[34rem] max-w-[90vw]" testId="dashboard-time-popover">
        <div id={popupId} className="grid grid-cols-[1fr_11rem]">
          <div className="flex min-w-0 flex-col gap-2.5 border-r border-stroke-neutral-muted p-3">
            <ListHeader className="px-0 py-0 text-xs">{t('dashboards.view.absolute')}</ListHeader>
            <Field label={t('dashboards.view.from')}>
              {(ids) => <TextField {...ids} size="small" mono value={from} onChange={(e) => setFrom(e.target.value)} aria-invalid={problem === 'from' || (skipped && skips(from, range.from))} data-testid="dashboard-time-from" />}
            </Field>
            <Field label={t('dashboards.view.to')}>
              {(ids) => <TextField {...ids} size="small" mono value={to} onChange={(e) => setTo(e.target.value)} aria-invalid={problem === 'to' || problem === 'order' || (skipped && skips(to, range.to))} data-testid="dashboard-time-to" />}
            </Field>
            <p className="min-h-4 text-xs text-fg-critical" role="status" data-testid="dashboard-time-problem">{problem ? t(`dashboards.view.problem.${problem}`, { zone: zoneLabel(timezone, nowMs, t('dashboards.view.zoneBrowser')) }) : ''}</p>
            <ActionButton size="small" className="w-fit" disabled={problem !== null} onClick={() => pick(next)} data-testid="dashboard-time-apply">
              {t('dashboards.view.apply')}
            </ActionButton>
            {recent.length > 0 && (
              <div className="flex flex-col gap-1">
                <ListHeader className="px-0 py-0 text-xs">{t('dashboards.view.recent')}</ListHeader>
                <ul className="flex flex-col">
                  {recent.map((r) => (
                    <li key={`${r.from}|${r.to}`}>
                      <PickerRow onClick={() => pick({ from: absoluteText(r.from, 'browser'), to: absoluteText(r.to, 'browser') })} className="min-h-[24px] px-2 py-1 text-xs" title={label(r)} data-testid="dashboard-time-recent">
                        <span className="truncate">{label(r)}</span>
                      </PickerRow>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <div className="flex flex-col gap-1">
              <ListHeader className="px-0 py-0 text-xs">{t('dashboards.view.zone')}</ListHeader>
              <Select size="small" options={zones} value={timezone || 'browser'} onChange={onTimezone} ariaLabel={t('dashboards.view.zone')} testId="dashboard-time-zone" />
            </div>
          </div>
          <ScrollFog as="ul" className="flex max-h-80 flex-col p-1.5" aria-label={t('dashboards.view.quick')}>
            {[...calendarRanges(timeOpts?.fiscalYearStartMonth).map((q) => ({ ...q, cal: true })), ...QUICK_RANGES.map((q) => ({ ...q, cal: false }))].map((q) => {
              const on = q.from === range.from && q.to === range.to
              return (
                <li key={q.key}>
                  <PickerRow
                    aria-pressed={on}
                    onClick={() => pick({ from: q.from, to: q.to })}
                    className="min-h-[24px] px-2 py-1 text-xs"
                    data-testid={q.cal ? `dashboard-calendar-${q.key}` : `dashboard-quick-${q.key}`}
                  >
                    {q.cal ? t(`dashboards.view.calendar.${q.key}`) : t('dashboards.view.last', { span: q.key })}
                  </PickerRow>
                </li>
              )
            })}
          </ScrollFog>
        </div>
        </Popover>
      )}
    </div>
  )
}
