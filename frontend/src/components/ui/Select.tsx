import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type FocusEvent as ReactFocusEvent, type CSSProperties } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { Check, ChevronDown, X } from '@/components/ui/icons'
import { useDismiss } from '@/hooks/useDismiss'
import { FIELD_SIZE, type FieldSize } from './fieldSize'
import { placeOutside } from './listOutside'
import { clipOf, nextOptionIndex, pickOption, placeList, scrollTopToShow, showOption } from '../dropdownPick'

// Shaped after SEED Design's Select, Apache-2.0.
export interface SelectOption {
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
  /** options of one group follow each other under its name */
  group?: string
}

export interface SelectProps {
  options: SelectOption[]
  value: string
  onChange: (value: string) => void
  placeholder?: string
  /** Optional label above the dropdown */
  label?: string
  className?: string
  disabled?: boolean
  /** Optional test id, applied to the trigger button */
  testId?: string
  /** tiny 24px and xsmall 28.8px (inline, dense panels), small 32.4px (toolbars, above tables), medium 36px (default), large 46.8px */
  size?: FieldSize
  /** draws a clear button while a value is chosen; it gives onChange('') */
  clearable?: boolean
  readOnly?: boolean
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

const TRIGGER_WRAP: Record<FieldSize, string> = {
  tiny: 'min-h-[24px] py-0.5 px-2 text-xs',
  xsmall: 'min-h-8 py-1 px-3 text-xs',
  small: 'min-h-9 py-1.5 px-3 text-sm',
  medium: 'min-h-10 py-1.5 px-3.5 text-sm',
  large: 'min-h-13 py-2 px-4 text-base rounded-xl',
}

const pickableOptions = (box: HTMLElement | null) =>
  Array.from(box?.querySelectorAll<HTMLButtonElement>('[role="option"]:not([aria-disabled="true"])') ?? [])

export default function Select({
  options,
  value,
  onChange,
  placeholder,
  label,
  className = '',
  disabled = false,
  testId,
  size = 'medium',
  clearable = false,
  readOnly = false,
  placement = 'down',
  wrap = false,
  id,
  ariaLabel,
  ariaDescribedBy,
  ariaInvalid,
}: SelectProps) {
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
  const hasListHints = options.some((o) => o.listHint)
  // inside a Popover or Menu box, which scrolls and so clips: the list is placed on the window instead
  const [out, setOut] = useState<{ side: 'up' | 'down'; style: CSSProperties } | null>(null)
  useLayoutEffect(() => {
    const box = containerRef.current
    if (!isOpen || !box?.closest?.('.menu-float')) return
    const put = () => setOut(placeOutside(box.getBoundingClientRect(), window.innerHeight, hasListHints))
    put()
    document.addEventListener('scroll', put, true)
    return () => {
      document.removeEventListener('scroll', put, true)
      setOut(null)
    }
  }, [isOpen, hasListHints])
  const side = out?.side ?? (placement === 'auto' ? placed.side : placement)

  const selected = options.find((o) => o.value === value)
  const shown = selected?.label ?? placeholder ?? t('common.selectOption', 'Select…')

  const canClear = clearable && value !== '' && !!selected && !disabled && !readOnly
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
    if (disabled || readOnly) return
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
        <label id={labelId} htmlFor={triggerId} className="field-label">{label}</label>
      )}

      {/* trigger — same style as ClusterView namespace selector */}
      <button
        type="button"
        ref={triggerRef}
        id={triggerId}
        data-testid={testId}
        onClick={() => !disabled && !readOnly && setIsOpen(!isOpen)}
        data-readonly={readOnly || undefined}
        aria-haspopup="listbox"
        aria-controls={isOpen ? listId : undefined}
        aria-expanded={isOpen}
        aria-label={ariaLabel ? `${ariaLabel}: ${shown}` : undefined}
        aria-labelledby={label && !ariaLabel ? `${labelId} ${triggerId}` : undefined}
        aria-describedby={ariaDescribedBy}
        aria-invalid={ariaInvalid || undefined}
        disabled={disabled}
        className={`w-full ${wrap ? TRIGGER_WRAP[size] : FIELD_SIZE[size]} field transition-colors flex items-center gap-2 justify-between disabled:cursor-not-allowed ${canClear ? 'pr-16' : ''}`}
      >
        <span className={`flex items-center gap-2 font-medium ${wrap ? 'min-w-0 text-left' : 'truncate'}`}>
          {selected?.swatch && <span aria-hidden className="h-3 w-3 shrink-0 rounded-full forced-color-adjust-none" data-testid="dropdown-swatch" style={{ background: selected.swatch }} />}
          {selected?.icon && <span className="text-base shrink-0">{selected.icon}</span>}
          <span className={wrap ? '[overflow-wrap:anywhere]' : 'truncate'}>{shown}</span>
          {selected?.hint && !selected.muted && (
            <span className="text-t1 text-fg-neutral-muted shrink-0">({selected.hint})</span>
          )}
        </span>
        <ChevronDown
          className={`w-4 h-4 text-fg-neutral-muted shrink-0 transition-transform motion-reduce:transition-none ${
            isOpen ? 'rotate-180' : ''
          }`}
        />
      </button>

      {canClear && (
        <button type="button" className="btn-icon btn-small absolute right-8 bottom-1.5" aria-label={t('ui.clear')} onClick={() => { onChange(''); triggerRef.current?.focus() }}>
          <X aria-hidden className="h-3.5 w-3.5" />
        </button>
      )}

      {/* dropdown panel: the field's width; a list with notes may grow to fit them on one line (up to 24rem) */}
      {isOpen && (
        <div id={listId} ref={listRef} role="listbox" aria-labelledby={label ? labelId : triggerId} style={out?.style ?? (placement === 'auto' && placed.maxHeight ? { maxHeight: placed.maxHeight } : undefined)} className={`absolute ${side === 'up' ? 'bottom-full mb-2' : 'top-full mt-2'} left-0 ${hasListHints ? 'min-w-full w-max max-w-[min(24rem,90vw)]' : 'w-full'} menu z-200 max-h-[260px] overflow-y-auto`}>
          {options.map((opt, i) => {
            const isSelected = opt.value === value
            const head = opt.group && opt.group !== options[i - 1]?.group ? opt.group : null
            const item = (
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
                className={`menu-item ${hasListHints ? 'whitespace-nowrap' : ''} focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-stroke-focus-ring transition-colors ${
                  opt.disabled ? 'text-fg-disabled cursor-not-allowed' : opt.muted ? 'opacity-50' : ''
                }`}
              >
                {opt.swatch && <span aria-hidden className="h-3 w-3 shrink-0 rounded-full forced-color-adjust-none" style={{ background: opt.swatch }} />}
                {opt.icon && (
                  <span className="text-base shrink-0">{opt.icon}</span>
                )}
                <span className={`${hasListHints ? 'min-w-0 truncate' : ''} ${isSelected ? '' : 'font-normal'}`} title={hasListHints ? opt.label : undefined}>{opt.label}</span>
                {(opt.listHint || opt.hint) && (
                  <span className="ml-auto pl-4 text-t1 text-fg-neutral-muted shrink-0">
                    {[opt.listHint, opt.hint].filter(Boolean).join(' · ')}
                  </span>
                )}
                {isSelected && <Check className={`h-4 w-4 shrink-0 text-fg-brand ${opt.listHint || opt.hint ? '' : 'ml-auto'}`} />}
              </button>
            )
            return head ? [<div key={`group-${head}`} role="presentation" className="menu-label">{head}</div>, item] : item
          })}
          {options.length === 0 && (
            <div className="px-4 py-2.5 text-sm text-fg-neutral-muted"><Trans i18nKey="common.noOptions" defaults="No options" /></div>
          )}
        </div>
      )}
    </div>
  )
}
