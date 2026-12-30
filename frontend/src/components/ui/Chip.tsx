// Shaped after SEED Design's chip (@seed-design/css 3.7.1, Apache-2.0).
import { Children, cloneElement, isValidElement, type ComponentProps, type HTMLAttributes, type ReactElement, type ReactNode } from 'react'
import { X } from '@/components/ui/icons'
import { pressByArrow } from './arrowKeys'
import { BusyContent } from './busy'
import { swallow } from './swallow'
import './pressScale'

const SIZE = { tiny: 'chip chip-small', small: 'chip', medium: 'chip chip-medium' } as const

interface ChipLook {
  size?: keyof typeof SIZE
  count?: ReactNode
  prefixIcon?: ReactNode
  /** of a chip standing for several: some of them are on */
  some?: boolean
  /** critical: a line in the state's colour, and words that wrap */
  tone?: 'critical'
  /** SEED's outlineWeak: a chosen chip is a soft fill and a line, for filters of which several are on */
  look?: 'outlineWeak'
}

type PressChip = ChipLook & ComponentProps<'button'> & {
  selected?: boolean
  selection?: 'pressed' | 'radio' | 'checkbox'
  loading?: boolean
  onRemove?: never
  removeLabel?: never
  as?: never
}
type RemovableChip = ChipLook & HTMLAttributes<HTMLSpanElement> & {
  onRemove: () => void
  removeLabel: string
  removeTitle?: string
  removeTestId?: string
  as?: 'span' | 'li'
  disabled?: boolean
  selected?: never
  selection?: never
  loading?: never
}
/** a chip that is only read (a file being read) */
type StaticChip = ChipLook & HTMLAttributes<HTMLElement> & {
  as: 'span' | 'li'
  onRemove?: never
  removeLabel?: never
  selected?: never
  selection?: never
  loading?: never
}
export type ChipProps = PressChip | RemovableChip | StaticChip

export function Chip(props: ChipProps) {
  const { size = 'small', count, prefixIcon, some, tone, look, className, children } = props
  const classes = [SIZE[size], className].filter(Boolean).join(' ')
  const words = (
    <>
      {prefixIcon && <span className="chip-prefix">{prefixIcon}</span>}
      <span className="chip-label">{children}{count !== undefined && <span className="chip-count">{count}</span>}</span>
    </>
  )

  if (props.onRemove) {
    const { size: _s, count: _n, prefixIcon: _p, some: _m, className: _c, children: _ch, tone: _t, look: _l, as: Tag = 'span', onRemove, removeLabel, removeTitle, removeTestId, disabled, ...rest } = props
    return (
      <Tag data-some={some || undefined} data-tone={tone} data-look={look} {...rest} className={classes}>
        {words}
        <button type="button" aria-label={removeLabel} title={removeTitle} data-testid={removeTestId} disabled={disabled} onClick={onRemove} className="chip-remove">
          <X className="h-3.5 w-3.5" />
        </button>
      </Tag>
    )
  }
  if (props.as) {
    const { size: _s, count: _n, prefixIcon: _p, some: _m, className: _c, children: _ch, tone: _t, look: _l, as: Tag, ...rest } = props
    return <Tag data-static data-tone={tone} data-look={look} {...rest} className={classes}>{words}</Tag>
  }
  const { size: _s, count: _n, prefixIcon: _p, some: _m, className: _c, children: _ch, tone: _t, look: _l, as: _a, selected, selection = 'pressed', loading, onClick, type = 'button', ...rest } = props
  const role = selection === 'pressed' ? undefined : selection
  return (
    <button
      type={type}
      role={role}
      aria-pressed={role ? undefined : selected}
      aria-checked={role ? (role === 'checkbox' && some ? 'mixed' : !!selected) : undefined}
      data-some={some || undefined}
      data-look={look}
      {...rest}
      aria-busy={loading || undefined}
      onClick={loading ? swallow : onClick}
      className={classes}
    >
      {loading ? <BusyContent>{words}</BusyContent> : words}
    </button>
  )
}

// a radio group is one Tab stop: the chosen chip; with none chosen every chip stays reachable
function oneStop(children: ReactNode): ReactNode {
  const chosen = (c: ReactNode) => isValidElement<{ selected?: boolean }>(c) && c.props.selected === true
  const any = Children.toArray(children).some(chosen)
  // mapped with none chosen too: the keys stay the same, so the first choice does not remount the chip with the focus
  return Children.map(children, (c) => any && isValidElement(c) ? cloneElement(c as ReactElement<{ tabIndex?: number }>, { tabIndex: chosen(c) ? 0 : -1 }) : c)
}

export function ChipGroup({ selection, className, children, onKeyDown, ...rest }: HTMLAttributes<HTMLDivElement> & { selection?: 'radio' }) {
  return (
    <div
      role={selection === 'radio' ? 'radiogroup' : rest['aria-label'] ? 'group' : undefined}
      {...rest}
      onKeyDown={(e) => {
        onKeyDown?.(e)
        if (selection === 'radio') pressByArrow(e, "[role='radio']", true)
      }}
      className={['chip-group', className].filter(Boolean).join(' ')}
    >
      {selection === 'radio' ? oneStop(children) : children}
    </div>
  )
}
