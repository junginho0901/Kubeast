// Shaped after SEED scroll-fog (@seed-design/css 3.7.1, Apache-2.0).
import { useRef, type HTMLAttributes, type Ref } from 'react'
import { useScrollEdges } from './useScrollEdges'

interface ScrollFogProps extends HTMLAttributes<HTMLDivElement> {
  axis?: 'x' | 'y'
  ref?: Ref<HTMLDivElement>
  as?: 'div' | 'ul'
}

/** A scroll box whose edges fade while more lies beyond them. `className` places it and caps its size. */
export default function ScrollFog({ axis = 'y', className = '', ref, children, as = 'div', ...rest }: ScrollFogProps) {
  const own = useRef<HTMLDivElement>(null)
  useScrollEdges(own, axis)
  const set = (el: HTMLDivElement | null) => {
    own.current = el
    if (typeof ref === 'function') ref(el)
    else if (ref) ref.current = el
  }
  const Tag = as as 'div'
  return (
    <Tag {...rest} ref={set} data-axis={axis} className={`scroll-fog ${axis === 'y' ? 'overflow-y-auto' : 'overflow-x-auto'} ${className}`}>
      {children}
    </Tag>
  )
}
