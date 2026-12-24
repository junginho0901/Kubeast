// Shaped after SEED Design's progress-circle (@seed-design/css 3.7.1, Apache-2.0).
import { Loader2, type IconProps } from '@/components/ui/icons'

const SIZES = { 14: 'h-3.5 w-3.5', 16: 'h-4 w-4', 20: 'h-5 w-5', 24: 'h-6 w-6', 32: 'h-8 w-8', 40: 'h-10 w-10' } as const
const TONES = { inherit: '', neutral: 'text-fg-neutral-muted', brand: 'text-fg-brand', warning: 'text-fg-warning' } as const

type Props = Omit<IconProps, 'size' | 'on' | 'ref'> & {
  size?: keyof typeof SIZES
  tone?: keyof typeof TONES
  /** What is being waited for. Read by screen readers, and shown when reduced motion stops the circle */
  label?: string
}

export function ProgressCircle({ size = 16, tone = 'inherit', label, className = '', ...rest }: Props) {
  const circle = (
    <Loader2
      {...rest}
      className={['animate-spin motion-reduce:animate-none shrink-0', SIZES[size], TONES[tone], className].filter(Boolean).join(' ')}
    />
  )
  if (!label) return circle
  return (
    <span className="inline-flex items-center gap-2">
      {circle}
      <span className="sr-only motion-reduce:not-sr-only">{label}</span>
    </span>
  )
}
