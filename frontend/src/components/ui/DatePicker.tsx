// Shaped after SEED Design's DatePicker, Apache-2.0: a calendar in a popover beside the typed field.
import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Calendar, ChevronLeft, ChevronRight } from '@/components/ui/icons'
import { useDismiss } from '@/hooks/useDismiss'
import { addMonths, dayOf, dayText, monthStart, monthWeeks, moveDay, pickRange, withEdge } from './calendar'
import { usePopoverPlace } from './anchored'

const made = new Map<string, Record<'title' | 'full' | 'short' | 'long', Intl.DateTimeFormat>>()
function formatsOf(lang: string) {
  let f = made.get(lang)
  if (!f) {
    f = {
      title: new Intl.DateTimeFormat(lang, { year: 'numeric', month: 'long' }),
      full: new Intl.DateTimeFormat(lang, { dateStyle: 'full' }),
      short: new Intl.DateTimeFormat(lang, { weekday: 'short' }),
      long: new Intl.DateTimeFormat(lang, { weekday: 'long' }),
    }
    made.set(lang, f)
  }
  return f
}

interface Common {
  /** name of the button; "Open calendar" when none */
  label?: string
  /** first and last day that can be picked, YYYY-MM-DD */
  min?: string
  max?: string
  /** 0 Sunday (ko and en) to 6 */
  weekStart?: number
  disabled?: boolean
  testId?: string
}

export type DatePickerProps = Common & (
  /** with `edge` the pick carries a time: the value's own, else 00:00 (start) or 23:59 (end) */
  | { mode?: 'single'; value: string; onPick: (day: string) => void; edge?: 'start' | 'end' }
  | { mode: 'range'; start: string; end: string; onRangeChange: (start: string, end: string) => void }
)

export function DatePicker(props: DatePickerProps) {
  const { label, min, max, weekStart = 0, disabled, testId } = props
  const range = props.mode === 'range' ? props : null
  const value = props.mode === 'range' ? props.start : props.value
  const { t, i18n } = useTranslation()
  const lang = i18n?.language ?? 'en'
  const [open, setOpen] = useState(false)
  const [cursor, setCursor] = useState(() => new Date())
  const [view, setView] = useState(() => monthStart(new Date()))
  const box = useRef<HTMLSpanElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const takeFocus = useRef(false)
  const ids = useId()
  const months = range ? 2 : 1

  useDismiss(open, box, setOpen)
  const place = usePopoverPlace(open, box, panel)

  useEffect(() => {
    if (!open || !takeFocus.current) return
    takeFocus.current = false
    panel.current?.querySelector<HTMLButtonElement>(`[data-day="${dayText(cursor)}"]`)?.focus()
  }, [open, cursor, view])

  const show = () => {
    const at = dayOf(value) ?? new Date()
    setCursor(at)
    setView(monthStart(at))
    takeFocus.current = true
    setOpen(true)
  }
  const close = () => { setOpen(false); trigger.current?.focus() }
  const moveTo = (day: Date) => {
    takeFocus.current = true
    setCursor(day)
    if (day < view) setView(monthStart(day))
    else if (day >= monthStart(view, months)) setView(monthStart(day, 1 - months))
  }
  const turn = (n: number) => { setView(monthStart(view, n)); setCursor(addMonths(cursor, n)) }
  const pick = (day: string) => {
    if ((min && day < min) || (max && day > max)) return
    if (props.mode === 'range') {
      const [start, end] = pickRange(props.start, props.end, day)
      props.onRangeChange(start, end)
      if (end) close()
      return
    }
    props.onPick(withEdge(day, value, props.edge))
    close()
  }
  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (!(e.target as HTMLElement).dataset?.day) return
    const next = moveDay(e.key, cursor, e.shiftKey, weekStart)
    if (!next) return
    e.preventDefault()
    moveTo(next)
  }

  const { title, full, short, long } = formatsOf(lang)
  // 2023-01-01 was a Sunday
  const weekdays = Array.from({ length: 7 }, (_, i) => new Date(2023, 0, 1 + ((weekStart + i) % 7)))
  const today = dayText(new Date())
  const from = range ? range.start.slice(0, 10) : value.slice(0, 10)
  const to = range ? range.end.slice(0, 10) : from

  return (
    <span className="relative inline-flex" ref={box}>
      <button type="button" ref={trigger} className="btn-icon" aria-label={label ?? t('ui.openCalendar')} aria-haspopup="dialog" aria-expanded={open} disabled={disabled} onClick={() => (open ? setOpen(false) : show())} data-testid={testId}>
        <Calendar aria-hidden className="h-4 w-4" />
      </button>
      {open && (
        // a click must not reach a <label> around the field
        <div ref={panel} role="dialog" aria-label={label ?? t('ui.calendar')} onClick={(e) => e.preventDefault()} onKeyDown={onKeyDown} className={`popover-panel menu ${place} w-max p-3`}>
          <div className="flex items-center justify-between gap-2">
            <button type="button" className="btn-icon" aria-label={t('ui.previousMonth')} onClick={() => turn(-1)}><ChevronLeft aria-hidden className="h-4 w-4" /></button>
            <div className="flex flex-1 justify-around gap-6 text-sm font-bold" aria-live="polite">
              {Array.from({ length: months }, (_, i) => <span key={i} id={`${ids}-m${i}`}>{title.format(monthStart(view, i))}</span>)}
            </div>
            <button type="button" className="btn-icon" aria-label={t('ui.nextMonth')} onClick={() => turn(1)}><ChevronRight aria-hidden className="h-4 w-4" /></button>
          </div>
          <div className="mt-2 flex gap-4">
            {Array.from({ length: months }, (_, i) => (
              <div key={i} role="grid" aria-labelledby={`${ids}-m${i}`} className="calendar">
                <div role="row">
                  {weekdays.map((d) => <span key={d.getDay()} role="columnheader" aria-label={long.format(d)} className="calendar-weekday">{short.format(d)}</span>)}
                </div>
                {monthWeeks(monthStart(view, i), weekStart).map((week, w) => (
                  <div role="row" key={w}>
                    {week.map((d, n) => {
                      if (!d) return <span key={n} role="gridcell" className="calendar-blank" />
                      const day = dayText(d)
                      const chosen = day === from || day === to
                      const off = (!!min && day < min) || (!!max && day > max)
                      return (
                        <span key={day} role="gridcell" aria-selected={chosen || (day > from && day < to)} className="calendar-cell" data-in-range={!!to && day > from && day < to ? true : undefined}>
                          <button
                            type="button"
                            className="calendar-day"
                            data-day={day}
                            data-chosen={chosen || undefined}
                            aria-label={full.format(d)}
                            aria-current={day === today ? 'date' : undefined}
                            aria-pressed={chosen}
                            aria-disabled={off || undefined}
                            tabIndex={day === dayText(cursor) ? 0 : -1}
                            onClick={() => pick(day)}
                          >
                            {d.getDate()}
                          </button>
                        </span>
                      )
                    })}
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}
    </span>
  )
}
