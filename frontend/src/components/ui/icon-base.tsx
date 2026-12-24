// Behind components/ui/icons: one place for size, aria-hidden, data-icon and SEED's Line or Fill.
// SEED iconography: Fill at 16px and under, in buttons and chips and beside bold words, and for "on"; Line elsewhere.
import { forwardRef, type ForwardRefExoticComponent, type ReactElement, type ReactNode, type RefAttributes, type SVGProps } from 'react'
import './icon-base.css'

export type IconProps = Omit<SVGProps<SVGSVGElement>, 'ref'> & { size?: number | string; on?: boolean }
export type LucideIcon = ForwardRefExoticComponent<IconProps & RefAttributes<SVGSVGElement>>

type SeedGlyph = ForwardRefExoticComponent<Omit<IconProps, 'size' | 'on'> & { size?: number } & RefAttributes<SVGSVGElement>>

const SMALL_CLASS = /(^|\s)(h|w|size)-(2|2\.5|3|3\.5|4)(\s|$)/

function isSmall(size: IconProps['size'], className?: string) {
  return size === undefined ? SMALL_CLASS.test(className ?? '') : Number(size) <= 16
}

// The paths of a SEED drawing without its <svg>, to put both weights in one; SEED's components are plain forwardRefs
function paths(glyph: SeedGlyph): ReactNode {
  const { render } = glyph as unknown as { render: (props: object, ref: null) => ReactElement<{ children: ReactNode }> }
  return render({}, null).props.children
}

export function seedIcon(name: string, Line: SeedGlyph, Fill: SeedGlyph): LucideIcon {
  return forwardRef<SVGSVGElement, IconProps>(function Icon({ size = 24, on, ...props }, ref) {
    const named = Object.keys(props).some((key) => key.startsWith('aria-') || key === 'role' || key === 'title')
    const shared = { 'aria-hidden': named ? undefined : true, 'data-icon': name, ...props }
    const filled = on ?? (isSmall(size === 24 ? undefined : size, props.className) || undefined)
    if (filled !== undefined) {
      const Glyph = filled ? Fill : Line
      return <Glyph ref={ref} size={size as number} {...shared} />
    }
    // Large, or sized by a stylesheet: icon-base.css picks the weight from what is around it
    return (
      <svg ref={ref} viewBox="0 0 24 24" fill="none" width={size} height={size} {...shared}>
        <g className="icon-line">{paths(Line)}</g>
        <g className="icon-fill">{paths(Fill)}</g>
      </svg>
    )
  })
}

// SEED's strokes on its 24 grid are 2 (Line) and 2.4 (Fill); lucide is drawn to match
export function lucideIcon(name: string, Glyph: ForwardRefExoticComponent<Omit<IconProps, 'on'> & RefAttributes<SVGSVGElement>>): LucideIcon {
  return forwardRef<SVGSVGElement, IconProps>(function Icon({ on: _on, size, strokeWidth, ...props }, ref) {
    const width = strokeWidth ?? (isSmall(size, props.className) ? 2.4 : 2)
    return <Glyph ref={ref} size={size} strokeWidth={width} data-icon={name} {...props} />
  })
}
