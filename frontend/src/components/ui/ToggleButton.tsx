// Shaped after SEED Design's toggle-button (@seed-design/css 3.7.1, Apache-2.0).
import { ActionButton, type ActionButtonProps } from './ActionButton'

export type ToggleButtonProps = Omit<ActionButtonProps, 'variant' | 'pressed' | 'size' | 'hcPrimary'> & {
  pressed: boolean
  onPressedChange: (pressed: boolean) => void
  variant?: 'neutralWeak' | 'brandSolid'
  size?: 'tiny' | 'xsmall' | 'small'
}

export function ToggleButton({ pressed, onPressedChange, variant = 'neutralWeak', size = 'xsmall', onClick, className, ...rest }: ToggleButtonProps) {
  return (
    <ActionButton
      {...rest}
      // brandSolid is SEED's "follow" shape: the accent until it is on, a neutral button after
      variant={variant === 'brandSolid' && !pressed ? 'brandSolid' : 'neutralWeak'}
      size={size}
      className={[size === 'small' && 'rounded-full px-4', className].filter(Boolean).join(' ') || undefined}
      pressed={pressed}
      onClick={(e) => {
        onClick?.(e)
        onPressedChange(!pressed)
      }}
    />
  )
}
