import type { HTMLAttributes } from 'react'

const TONES = { brand: '', informative: '[&>*]:!bg-bg-informative-solid', neutral: '[&>*]:!bg-bg-neutral-solid-muted', positive: '[&>*]:!bg-bg-positive-solid', warning: '[&>*]:!bg-mark-warning', critical: '[&>*]:!bg-bg-critical-solid' } as const

type Props = Omit<HTMLAttributes<HTMLDivElement>, 'role'> & {
  'aria-label': string
  value: number
  max?: number
  tone?: keyof typeof TONES
}

export function ProgressBar({ value, max = 100, tone = 'brand', className = '', ...rest }: Props) {
  const now = Number.isFinite(value) ? Math.min(Math.max(value, 0), max) : 0
  return (
    <div {...rest} role="progressbar" aria-valuemin={0} aria-valuemax={max} aria-valuenow={now} className={`progress ${TONES[tone]} ${className}`}>
      <div style={{ width: `${max > 0 ? (now / max) * 100 : 0}%` }} />
    </div>
  )
}
