/** SEED's field sizes at 0.9: medium 36px (default), small 32.4px (toolbars, above tables), large 46.8px; xsmall 28.8px and tiny 24px are for dense panels. */
export type FieldSize = 'tiny' | 'xsmall' | 'small' | 'medium' | 'large'

export const FIELD_SIZE: Record<FieldSize, string> = {
  tiny: 'h-[24px] px-2 text-xs',
  xsmall: 'h-8 px-3 text-xs',
  small: 'h-9 px-3 text-sm',
  medium: 'h-10 px-3.5 text-sm',
  large: 'h-13 gap-2.5 px-4 text-base rounded-r3',
}
