import type { HTMLAttributes, Ref } from 'react'

interface HoverCardProps extends HTMLAttributes<HTMLDivElement> {
  // the place inside the nearest positioned box (a chart); left out, `style` or `className` places it
  x?: number
  y?: number
  // the pointer can move onto it to read or copy (WCAG 1.4.13). Its owner shows it on keyboard focus too and hides it
  // on Escape (useHoverTip), and draws it inside the element whose mouseleave closes it.
  interactive?: boolean
  ref?: Ref<HTMLDivElement>
  // placed on the window instead of inside the chart
  fixed?: boolean
}

/** A chart's readout under the pointer. Unless `interactive`, it takes no press. */
export default function HoverCard({ x, y, interactive, fixed, className = '', style, children, ...rest }: HoverCardProps) {
  return (
    <div {...rest} className={`hovercard ${interactive ? '' : 'pointer-events-none'} ${fixed ? 'fixed' : 'absolute'} z-20 ${className}`} style={{ left: x, top: y, ...style }}>
      {children}
    </div>
  )
}
