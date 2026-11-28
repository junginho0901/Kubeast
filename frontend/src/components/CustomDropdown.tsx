import { useRef, useState } from 'react'
import { Trans } from 'react-i18next'
import { ChevronDown, CheckCircle } from 'lucide-react'
import { useDismiss } from '@/hooks/useDismiss'

export interface DropdownOption {
  value: string
  label: string
  /** Optional icon or emoji displayed before the label */
  icon?: string
  /** Extra info displayed after the label (dimmed) */
  hint?: string
  /** Extra info displayed after the label in the open list only, not in the closed field */
  listHint?: string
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
  /** 'up' opens the panel above the trigger (a control at the bottom of the screen) */
  placement?: 'down' | 'up'
  /** The chosen label goes on to a second line where the field is narrower than its words (a column of a grid, a longer
   *  translation) instead of being cut; on one line the field keeps the height of its size */
  wrap?: boolean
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

/**
 * CustomDropdown — matches the style used in ClusterView / Monitoring / Pods
 * (bg-slate-700 trigger, sky CheckCircle on selected item)
 */
export default function CustomDropdown({
  options,
  value,
  onChange,
  placeholder = 'Select…',
  label,
  className = '',
  disabled = false,
  testId,
  size = 'md',
  placement = 'down',
  wrap = false,
}: CustomDropdownProps) {
  const [isOpen, setIsOpen] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)

  // close on a press outside or Escape
  useDismiss(isOpen, containerRef, setIsOpen)

  const hasListHints = options.some((o) => o.listHint)
  const selected = options.find((o) => o.value === value)

  return (
    <div className={`relative ${className}`} ref={containerRef}>
      {label && (
        <label className="block text-xs font-semibold text-slate-400 mb-1">{label}</label>
      )}

      {/* trigger — same style as ClusterView namespace selector */}
      <button
        type="button"
        data-testid={testId}
        onClick={() => !disabled && setIsOpen(!isOpen)}
        aria-expanded={isOpen}
        disabled={disabled}
        className={`w-full ${wrap ? TRIGGER_WRAP[size] : TRIGGER_SIZE[size]} bg-slate-700 hover:bg-slate-600 text-ink rounded-lg border border-slate-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-400 focus:border-primary-500 transition-colors flex items-center gap-2 justify-between disabled:opacity-50 disabled:cursor-not-allowed`}
      >
        <span className={`flex items-center gap-2 font-medium ${wrap ? 'min-w-0 text-left' : 'truncate'}`}>
          {selected?.icon && <span className="text-base shrink-0">{selected.icon}</span>}
          <span className={wrap ? '[overflow-wrap:anywhere]' : 'truncate'}>{selected?.label ?? placeholder}</span>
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
        <div className={`absolute ${placement === 'up' ? 'bottom-full mb-2' : 'top-full mt-2'} left-0 ${hasListHints ? 'min-w-full w-max max-w-[min(24rem,90vw)]' : 'w-full'} bg-slate-700 border border-slate-600 rounded-lg shadow-xl z-200 max-h-[260px] overflow-y-auto`}>
          {options.map((opt) => {
            const isSelected = opt.value === value
            return (
              <button
                key={opt.value}
                type="button"
                data-testid={opt.testId}
                onClick={() => {
                  if (!opt.disabled) {
                    onChange(opt.value)
                    setIsOpen(false)
                  }
                }}
                className={`w-full px-4 py-2.5 text-left text-sm text-ink ${hasListHints ? 'whitespace-nowrap' : ''} hover:bg-slate-600 transition-colors flex items-center gap-2 first:rounded-t-lg last:rounded-b-lg ${
                  opt.disabled ? 'opacity-40 cursor-not-allowed' : opt.muted ? 'opacity-50' : ''
                }`}
              >
                {isSelected && (
                  <CheckCircle className="w-4 h-4 text-primary-400 shrink-0" />
                )}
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
