import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type FocusEvent as ReactFocusEvent } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { ChevronDown, CheckCircle } from 'lucide-react'
import { useDismiss } from '@/hooks/useDismiss'
import { clipOf, nextOptionIndex, pickOption, placeList, scrollTopToShow, showOption } from './dropdownPick'

export interface DropdownOption {
  value: string
  label: string
  /** Optional icon or emoji displayed before the label */
  icon?: string
  /** Extra info displayed after the label (dimmed) */
  hint?: string
  /** Extra info displayed after the label in the open list only, not in the closed field */
  listHint?: string
  /** A CSS colour drawn as a small round swatch before the label, in the closed field and in the list */
  swatch?: string
  /** If true the option is dimmed and cannot be picked */
  disabled?: boolean
  /** If true the option is dimmed but can still be picked (the form then says why it cannot be used yet); its hint
   *  shows in the list, not in the closed field */
  muted?: boolean
  /** Optional test id, applied to this option's button */
  testId?: string
}

interface CustomDropdownProps {
  options: DropdownOption[]
  value: string
  onChange: (value: string) => void
  placeholder?: string
  /** Optional label above the dropdown */
  label?: string
  className?: string
  disabled?: boolean
  /** Optional test id, applied to the trigger button */
  testId?: string
  /** Trigger height: sm = h-8 text-xs (inline toolbars), md = h-10 (default), lg = h-12 (next to h-12 search fields) */
  size?: 'sm' | 'md' | 'lg'
  /** 'up' opens the panel above the trigger (a control at the bottom of the screen); 'auto' opens it below and turns it
   *  up when the room below (to the screen or the window's scroll box) cannot hold it and the room above can */
  placement?: 'down' | 'up' | 'auto'
  /** The chosen label goes on to a second line where the field is narrower than its words (a column of a grid, a longer
   *  translation) instead of being cut; on one line the field keeps the height of its size */
  wrap?: boolean
  /** The trigger's id, so a form label can name it (htmlFor) and a hint or problem can describe it */
  id?: string
  ariaLabel?: string
  ariaDescribedBy?: string
  ariaInvalid?: boolean
}

const TRIGGER_SIZE: Record<NonNullable<CustomDropdownProps['size']>, string> = {
  sm: 'h-8 px-3 text-xs',
  md: 'h-10 px-4 text-sm',
  lg: 'h-12 px-4 text-sm',
}
const TRIGGER_WRAP: Record<NonNullable<CustomDropdownProps['size']>, string> = {
  sm: 'min-h-8 py-1 px-3 text-xs',
  md: 'min-h-10 py-2 px-4 text-sm',
  lg: 'min-h-12 py-2 px-4 text-sm',
}

const pickableOptions = (box: HTMLElement | null) =>
  Array.from(box?.querySelectorAll<HTMLButtonElement>('[role="option"]:not([aria-disabled="true"])') ?? [])

/**
 * CustomDropdown — matches the style used in ClusterView / Monitoring / Pods
 * (bg-slate-700 trigger, sky CheckCircle on selected item)
 */
export default function CustomDropdown({
  options,
  value,
  onChange,
  placeholder,
  label,
  className = '',
  disabled = false,
  testId,
  size = 'md',
  placement = 'down',
  wrap = false,
  id,
  ariaLabel,
  ariaDescribedBy,
  ariaInvalid,
}: CustomDropdownProps) {
  const { t } = useTranslation()
  const [isOpen, setIsOpen] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const ids = useId()
  const listId = `${ids}-list`
  const labelId = `${ids}-label`
  const triggerId = id ?? `${ids}-trigger`

  // close on a press outside or Escape
  useDismiss(isOpen, containerRef, setIsOpen)

  // placement="auto": the side is worked out as the list opens, before it is painted, from the room the field has
  const [placed, setPlaced] = useState<ReturnType<typeof placeList>>({ side: 'down', maxHeight: null })
  useLayoutEffect(() => {
    if (!isOpen || placement !== 'auto') return
    const box = containerRef.current
    const list = listRef.current
    if (!box || !list) return
    // the list is fixed to the field's box (a label above the trigger is in it), so the room is measured from the box
    setPlaced(placeList(box.getBoundingClientRect(), clipOf(box, { height: window.innerHeight }), list.scrollHeight))
  }, [isOpen, placement, options.length])
  const side = placement === 'auto' ? placed.side : placement

  const hasListHints = options.some((o) => o.listHint)
  const selected = options.find((o) => o.value === value)
  const shown = selected?.label ?? placeholder ?? t('common.selectOption', 'Select…')

  const optionButtons = () => pickableOptions(containerRef.current)
  // an arrow key's option is shown wherever it is: the list, a window's scroll box and the page move only as far as they must
  const focusOption = (button: HTMLButtonElement | undefined) => {
    if (button) showOption(button)
  }

  // an opened list puts the focus on the chosen option (else the first), as a native select does; a list the room cut
  // shorter (placed.maxHeight) shows it again at its new height
  useEffect(() => {
    if (!isOpen) return
    const buttons = pickableOptions(containerRef.current)
    const chosen = buttons.find((b) => b.getAttribute('aria-selected') === 'true')
    const first = chosen ?? buttons[0]
    if (!first) return
    first.focus({ preventScroll: true })
    if (listRef.current) listRef.current.scrollTop = scrollTopToShow(listRef.current, first)
  }, [isOpen, placed.maxHeight])

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (disabled) return
    const arrows = e.key === 'ArrowDown' || e.key === 'ArrowUp'
    if (!isOpen) {
      if (arrows && e.target === triggerRef.current) {
        e.preventDefault()
        setIsOpen(true)
      }
      return
    }
    const buttons = optionButtons()
    if (buttons.length === 0) return
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement)
    const next = nextOptionIndex(e.key, at, buttons.length)
    if (next < 0) return
    e.preventDefault()
    focusOption(buttons[next])
  }

  // Tab out of the list leaves it closed; a press inside (relatedTarget null in some browsers) does not
  const onBlur = (e: ReactFocusEvent<HTMLDivElement>) => {
    if (isOpen && e.relatedTarget && !containerRef.current?.contains(e.relatedTarget as Node)) setIsOpen(false)
  }

  return (
    <div className={`relative ${className}`} ref={containerRef} onKeyDown={onKeyDown} onBlur={onBlur}>
      {label && (
        <label id={labelId} htmlFor={triggerId} className="block text-xs font-semibold text-slate-400 mb-1">{label}</label>
      )}

      {/* trigger — same style as ClusterView namespace selector */}
      <button
        type="button"
        ref={triggerRef}
        id={triggerId}
        data-testid={testId}
        onClick={() => !disabled && setIsOpen(!isOpen)}
        aria-haspopup="listbox"
        aria-controls={isOpen ? listId : undefined}
        aria-expanded={isOpen}
        aria-label={ariaLabel ? `${ariaLabel}: ${shown}` : undefined}
        aria-labelledby={label && !ariaLabel ? `${labelId} ${triggerId}` : undefined}
        aria-describedby={ariaDescribedBy}
        aria-invalid={ariaInvalid || undefined}
        disabled={disabled}
        className={`w-full ${wrap ? TRIGGER_WRAP[size] : TRIGGER_SIZE[size]} bg-slate-700 hover:bg-slate-600 text-ink rounded-lg border border-control focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-400 focus:border-primary-500 transition-colors flex items-center gap-2 justify-between disabled:opacity-50 disabled:cursor-not-allowed`}
      >
        <span className={`flex items-center gap-2 font-medium ${wrap ? 'min-w-0 text-left' : 'truncate'}`}>
          {selected?.swatch && <span aria-hidden className="h-3 w-3 shrink-0 rounded-full forced-color-adjust-none" data-testid="dropdown-swatch" style={{ background: selected.swatch }} />}
          {selected?.icon && <span className="text-base shrink-0">{selected.icon}</span>}
          <span className={wrap ? '[overflow-wrap:anywhere]' : 'truncate'}>{shown}</span>
          {selected?.hint && !selected.muted && (
            <span className="text-[10px] text-slate-400 shrink-0">({selected.hint})</span>
          )}
        </span>
        <ChevronDown
          className={`w-4 h-4 text-slate-400 shrink-0 transition-transform motion-reduce:transition-none ${
            isOpen ? 'rotate-180' : ''
          }`}
        />
      </button>

      {/* dropdown panel: the field's width; a list with notes may grow to fit them on one line (up to 24rem) */}
      {isOpen && (
        <div id={listId} ref={listRef} role="listbox" aria-labelledby={label ? labelId : triggerId} style={placement === 'auto' && placed.maxHeight ? { maxHeight: placed.maxHeight } : undefined} className={`absolute ${side === 'up' ? 'bottom-full mb-2' : 'top-full mt-2'} left-0 ${hasListHints ? 'min-w-full w-max max-w-[min(24rem,90vw)]' : 'w-full'} bg-slate-700 border border-slate-600 rounded-lg shadow-xl z-200 max-h-[260px] overflow-y-auto`}>
          {options.map((opt) => {
            const isSelected = opt.value === value
            return (
              <button
                key={opt.value}
                type="button"
                role="option"
                aria-selected={isSelected}
                aria-disabled={opt.disabled || undefined}
                data-testid={opt.testId}
                onClick={() => {
                  if (!opt.disabled) {
                    pickOption(value, opt.value, onChange)
                    setIsOpen(false)
                  }
                }}
                className={`w-full px-4 py-2.5 text-left text-sm text-ink ${hasListHints ? 'whitespace-nowrap' : ''} hover:bg-slate-600 focus-visible:bg-slate-600 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary-400 transition-colors flex items-center gap-2 first:rounded-t-lg last:rounded-b-lg ${
                  opt.disabled ? 'opacity-40 cursor-not-allowed' : opt.muted ? 'opacity-50' : ''
                }`}
              >
                {isSelected && (
                  <CheckCircle className="w-4 h-4 text-primary-400 shrink-0" />
                )}
                {opt.swatch && <span aria-hidden className="h-3 w-3 shrink-0 rounded-full forced-color-adjust-none" style={{ background: opt.swatch }} />}
                {opt.icon && !isSelected && (
                  <span className="text-base shrink-0">{opt.icon}</span>
                )}
                <span className={`${hasListHints ? 'min-w-0 truncate' : ''} ${isSelected ? 'font-medium' : ''}`} title={hasListHints ? opt.label : undefined}>{opt.label}</span>
                {(opt.listHint || opt.hint) && (
                  <span className="ml-auto pl-4 text-[10px] text-slate-400 shrink-0">
                    {[opt.listHint, opt.hint].filter(Boolean).join(' · ')}
                  </span>
                )}
              </button>
            )
          })}
          {options.length === 0 && (
            <div className="px-4 py-2.5 text-sm text-slate-400"><Trans i18nKey="common.noOptions" defaults="No options" /></div>
          )}
        </div>
      )}
    </div>
  )
}
