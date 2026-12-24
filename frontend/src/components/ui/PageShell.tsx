// Widths after SEED Design's layout foundation (daangn/seed-design, Apache-2.0).
import type { HTMLAttributes } from 'react'

/** low: settings and forms. middle: details and administration. high: lists and dashboards. */
export type PageWidth = 'low' | 'middle' | 'high'

const WIDTHS: Record<PageWidth, string> = {
  low: 'mx-auto w-full max-w-[720px]',
  middle: 'mx-auto w-full max-w-[1040px]',
  high: 'w-full',
}

/** A page's width and the gap between its parts. The margin around it is Layout's main (p-8). */
export default function PageShell({ width = 'high', className = '', ...rest }: HTMLAttributes<HTMLDivElement> & { width?: PageWidth }) {
  return <div className={`flex flex-col gap-3 ${WIDTHS[width]} ${className}`.trim()} {...rest} />
}
