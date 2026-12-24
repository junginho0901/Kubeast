// The list under a combobox (SuggestInput's shape): the floating box, its listbox and the rows of it.
import type { HTMLAttributes, LiHTMLAttributes, ReactNode, Ref } from 'react'

type ListProps = HTMLAttributes<HTMLUListElement> & {
  ref?: Ref<HTMLUListElement>
  listed: boolean
  /** classes of the floating box (placing, width) */
  className?: string
  listClassName?: string
  /** drawn over and under the rows, inside the box */
  header?: ReactNode
  footer?: ReactNode
}

export function SuggestList({ id, listed, className = '', listClassName = '', header, footer, children, ...list }: ListProps) {
  return (
    <div
      hidden={!listed}
      // a press on the list or its scroll bar leaves the focus in the box; a click must not reach a <label> around it
      onMouseDown={(e) => { if ((e.target as Element).tagName !== 'INPUT') e.preventDefault() }}
      onClick={(e) => e.preventDefault()}
      className={`absolute left-0 overflow-hidden menu p-0 text-left text-xs font-normal normal-case text-fg-neutral shadow-xl ${className}`}
    >
      {header}
      <ul id={id} role="listbox" {...list} className={`overflow-y-auto py-1 ${listClassName}`}>{children}</ul>
      {footer}
    </div>
  )
}

export function SuggestOption({ active, className = '', ...row }: LiHTMLAttributes<HTMLLIElement> & { active: boolean }) {
  return (
    <li
      role="option"
      aria-selected={active}
      data-active={active || undefined}
      {...row}
      className={`flex cursor-pointer items-center gap-3 px-3 py-1.5 hover:bg-(--ui-floating-pressed) ${active ? 'bg-(--ui-floating-pressed)' : ''} ${className}`}
    />
  )
}
