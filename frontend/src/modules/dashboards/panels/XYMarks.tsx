import { useId } from 'react'

import { dotsPath, linePath } from './plotMath'
import type { XYSeriesLook } from './xy'

// The marks of one XY chart series: its line (width and dash as the options say) and its points (size, circle or square, the
// share of the colour they are filled with, and an outline ring around each). The plot is stretched over its box, so a
// point is a zero-length stroke with a round or square cap: its width is its size in pixels whatever the box.
export default function XYMarks({ pts, colour, look }: { pts: { x: number; y: number }[]; colour: string; look: XYSeriesLook }) {
  const id = useId()
  const cap = look.shape === 'square' ? 'square' : 'round'
  const dots = dotsPath(pts)
  const ring = look.strokeWidth > 0
  const outer = look.size + look.strokeWidth * 2
  return (
    <>
      {look.lines && (
        <path d={linePath([...pts].sort((a, b) => a.x - b.x))} fill="none" stroke={colour} strokeWidth={look.lineWidth} strokeDasharray={look.dash?.join(' ')} strokeLinecap={look.dash ? 'round' : undefined} vectorEffect="non-scaling-stroke" className="forced-color-adjust-none" data-testid="xy-line" />
      )}
      {look.points && ring && (
        <>
          <mask id={id} maskUnits="userSpaceOnUse" x={-20} y={-20} width={140} height={140}>
            <path d={dots} fill="none" stroke="white" strokeWidth={outer} strokeLinecap={cap} vectorEffect="non-scaling-stroke" />
            <path d={dots} fill="none" stroke="black" strokeWidth={look.size} strokeLinecap={cap} vectorEffect="non-scaling-stroke" />
          </mask>
          <path d={dots} fill="none" stroke={colour} strokeWidth={outer} strokeLinecap={cap} mask={`url(#${id})`} vectorEffect="non-scaling-stroke" className="forced-color-adjust-none" data-testid="xy-ring" />
        </>
      )}
      {look.points && (
        <path d={dots} fill="none" stroke={colour} strokeOpacity={look.fillOpacity} strokeWidth={look.size} strokeLinecap={cap} vectorEffect="non-scaling-stroke" className="forced-color-adjust-none" data-testid="xy-dots" data-shape={look.shape} />
      )}
    </>
  )
}
