// Shaped after SEED Design's skeleton (@seed-design/css 3.7.1, Apache-2.0).
import type { HTMLAttributes } from 'react'

const RADII = { 0: 'rounded-none', 8: 'rounded-lg', 16: 'rounded-r4', full: 'rounded-full' } as const

type Props = HTMLAttributes<HTMLSpanElement> & {
  width?: number | string
  height?: number | string
  radius?: keyof typeof RADII
}

export function Skeleton({ width, height, radius = 8, className = '', style, ...rest }: Props) {
  return <span aria-hidden="true" {...rest} className={`skeleton ${RADII[radius]} ${className}`} style={{ width, height, ...style }} />
}

// bar widths vary by column so the rows do not read as one block
const WIDTHS = ['70%', '45%', '55%', '35%', '60%']

/** Placeholder rows of a table's first read. They stay unseen for the first second (ui-components.css). */
export function TableSkeletonRows({ columns, rows = 5, label, testId }: { columns: number; rows?: number; label?: string; testId?: string }) {
  return (
    <>
      {Array.from({ length: rows }, (_, row) => (
        <tr key={row} className="skeleton-row" data-testid={testId} aria-hidden={row === 0 && label ? undefined : true}>
          {Array.from({ length: columns }, (_, col) => (
            <td key={col} className="px-4 py-3">
              {row === 0 && col === 0 && label && <span role="status" className="sr-only">{label}</span>}
              <Skeleton width={WIDTHS[(row + col) % WIDTHS.length]} height="0.875rem" className="block" />
            </td>
          ))}
        </tr>
      ))}
    </>
  )
}
