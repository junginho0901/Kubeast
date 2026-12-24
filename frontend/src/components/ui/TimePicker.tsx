// Shaped after SEED Design's TimePicker, Apache-2.0, as two lists (hours, minutes) rather than wheels.
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Clock } from '@/components/ui/icons'
import { useDismiss } from '@/hooks/useDismiss'
import { nextOptionIndex } from '../dropdownPick'
import { usePopoverPlace } from './anchored'
import { minuteChoices } from './inputText'

export interface TimePickerProps {
  /** HH:mm, or '' */
  value: string
  onChange: (time: string) => void
  minuteStep?: number
  /** name of the button; "Choose time" when none */
  label?: string
  disabled?: boolean
  testId?: string
}

const pad = (n: number) => String(n).padStart(2, '0')

export function TimePicker({ value, onChange, minuteStep = 5, label, disabled, testId }: TimePickerProps) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLSpanElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const [hour = '', minute = ''] = value ? value.split(':') : []

  useDismiss(open, box, setOpen)
  const place = usePopoverPlace(open, box, panel)

  useEffect(() => {
    if (!open) return
    const lists = Array.from(panel.current?.querySelectorAll<HTMLElement>('[role="listbox"]') ?? [])
    const chosen = lists.map((l) => l.querySelector<HTMLButtonElement>('[aria-selected="true"]') ?? l.querySelector('button'))
    chosen.forEach((b, i) => { if (b) lists[i].scrollTop = b.offsetTop - lists[i].clientHeight / 2 })
    chosen[0]?.focus({ preventScroll: true })
  }, [open])

  const onKeyDown = (e: ReactKeyboardEvent) => {
    const list = (e.target as HTMLElement).closest?.('[role="listbox"]')
    if (!list) return
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const lists = Array.from(panel.current?.querySelectorAll('[role="listbox"]') ?? [])
      const other = lists[lists.indexOf(list) + (e.key === 'ArrowRight' ? 1 : -1)]
      if (!other) return
      e.preventDefault()
      ;(other.querySelector<HTMLButtonElement>('[aria-selected="true"]') ?? other.querySelector('button'))?.focus()
      return
    }
    const buttons = Array.from(list.querySelectorAll('button'))
    const next = nextOptionIndex(e.key, buttons.indexOf(e.target as HTMLButtonElement), buttons.length)
    if (next < 0) return
    e.preventDefault()
    buttons[next].focus()
  }

  const column = (name: string, choices: string[], chosen: string, pick: (v: string) => void) => (
    <div role="listbox" aria-label={name} className="time-list">
      {choices.map((c, i) => (
        <button key={c} type="button" role="option" aria-selected={c === chosen} tabIndex={c === chosen || (!chosen && i === 0) ? 0 : -1} className="menu-item justify-center" onClick={() => pick(c)}>
          {c}
        </button>
      ))}
    </div>
  )

  return (
    <span className="relative inline-flex" ref={box}>
      <button type="button" ref={trigger} className="btn-icon" aria-label={label ?? t('ui.chooseTime')} aria-haspopup="dialog" aria-expanded={open} disabled={disabled} onClick={() => setOpen(!open)} data-testid={testId}>
        <Clock aria-hidden className="h-4 w-4" />
      </button>
      {open && (
        <div ref={panel} role="dialog" aria-label={label ?? t('ui.chooseTime')} onClick={(e) => e.preventDefault()} onKeyDown={onKeyDown} className={`popover-panel menu ${place} flex gap-1`}>
          {column(t('ui.hours'), Array.from({ length: 24 }, (_, i) => pad(i)), hour, (h) => onChange(`${h}:${minute || '00'}`))}
          {column(t('ui.minutes'), minuteChoices(minuteStep, minute), minute, (m) => { onChange(`${hour || '00'}:${m}`); setOpen(false); trigger.current?.focus() })}
        </div>
      )}
    </span>
  )
}
