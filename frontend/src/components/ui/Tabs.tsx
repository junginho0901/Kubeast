// Shaped after SEED Design's tabs, line type (@seed-design/css 3.7.1, Apache-2.0).
import { useRef, type HTMLAttributes, type ReactNode } from 'react'
import { Link, type To } from 'react-router-dom'
import { pressByArrow, type Activation } from './arrowKeys'
import { useSlidingIndicator } from './useSlidingIndicator'
import './pressScale'

export interface TabItem<T extends string = string> {
  value: T
  label: ReactNode
  icon?: ReactNode
  count?: ReactNode
  disabled?: boolean
  testId?: string
  to?: To
  /** the tab's own id and the id of the panel it shows */
  id?: string
  controls?: string
  title?: string
}

// fill: as tall as the row that holds the tabs, so the chosen one's line sits on the row's line
const SIZE = { small: 'h-10', medium: 'h-11', fill: '' } as const

export type TabsProps<T extends string> = Omit<HTMLAttributes<HTMLDivElement>, 'onChange' | 'aria-label'> & {
  value: T
  onValueChange: (value: T) => void
  'aria-label': string
  tabs: TabItem<T>[]
  size?: keyof typeof SIZE
  semantics?: 'tab' | 'pressed'
  /** manual where opening a tab acts (a shell, a followed log, a read that is sent) or drops a draft */
  activation?: Activation
}

export function Tabs<T extends string>({ value, onValueChange, tabs, size = 'small', semantics = 'tab', activation = 'automatic', className, onKeyDown, ...rest }: TabsProps<T>) {
  const ref = useRef<HTMLDivElement>(null)
  useSlidingIndicator(ref)
  const asTab = semantics === 'tab'
  const stop = tabs.find((tab) => tab.value === value && !tab.disabled) ?? tabs.find((tab) => !tab.disabled)
  return (
    <div
      ref={ref}
      role={asTab ? 'tablist' : 'group'}
      {...rest}
      onKeyDown={(e) => {
        onKeyDown?.(e)
        pressByArrow(e, ':scope > :is(button, a)', false, activation)
      }}
      className={['tabs', className].filter(Boolean).join(' ')}
    >
      {tabs.map((tab) => {
        const chosen = tab.value === value
        const props = {
          id: tab.id,
          role: asTab ? 'tab' : undefined,
          'aria-selected': asTab ? chosen : undefined,
          'aria-controls': tab.controls,
          tabIndex: asTab && tab !== stop ? -1 : undefined,
          title: tab.title,
          'data-testid': tab.testId,
          className: SIZE[size],
          onClick: () => onValueChange(tab.value),
        }
        const words = <>{tab.icon}{tab.label}{tab.count !== undefined && <span className="tabs-count">{tab.count}</span>}</>
        return tab.to !== undefined && !tab.disabled ? (
          <Link key={tab.value} to={tab.to} {...props} aria-current={!asTab && chosen ? 'page' : undefined}>{words}</Link>
        ) : (
          <button key={tab.value} type="button" {...props} aria-pressed={asTab ? undefined : chosen} disabled={tab.disabled}>{words}</button>
        )
      })}
      <span className="tabs-indicator" data-indicator-mark aria-hidden="true" />
    </div>
  )
}
