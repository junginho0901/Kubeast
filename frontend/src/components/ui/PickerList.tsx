// The popup list of a picker: plain buttons and checkbox lines, so their roles stay. Shape after SEED Design's menu, Apache-2.0.
import type { ComponentProps } from 'react'

const join = (...names: (string | undefined | false)[]) => names.filter(Boolean).join(' ')

export function PickerPanel({ inSidebar, className, ...rest }: ComponentProps<'div'> & { inSidebar?: boolean }) {
  // .sidenav-picker-list lets the side navigation show what hangs out of it
  return <div {...rest} className={join(inSidebar && 'sidenav-picker-list', 'menu picker-panel', className)} />
}

export function PickerRow({ type = 'button', className, ...rest }: ComponentProps<'button'>) {
  return <button type={type} {...rest} className={join('menu-item', className)} />
}

export function PickerLine({ className, ...rest }: ComponentProps<'label'>) {
  return <label {...rest} className={join('menu-item', className)} />
}

/** the button that opens a list at a table's footer */
export function PickerTrigger({ type = 'button', className, ...rest }: ComponentProps<'button'>) {
  return <button type={type} {...rest} className={join('btn-row btn-field', className)} />
}
