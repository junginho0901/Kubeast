// The old name of ui/Select for the screens that have not moved; its md was 32.4px, ui/Select's small.
import Select, { type SelectOption, type SelectProps } from './ui/Select'

export type DropdownOption = SelectOption

const SIZE = { sm: 'xsmall', md: 'small', lg: 'large' } as const

export default function CustomDropdown({ size = 'md', ...props }: Omit<SelectProps, 'size'> & { size?: keyof typeof SIZE }) {
  // called, not rendered: one component, one element tree (the old tests read it)
  return Select({ ...props, size: SIZE[size] })
}
