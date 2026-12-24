import type { HTMLAttributes } from 'react'

type Props = HTMLAttributes<HTMLDivElement> & {
  /** field: an editor a person types in, with the look of a text field (its ground lets a placeholder behind it show) */
  kind?: 'editor' | 'terminal' | 'field'
  height?: number | string
}

export function EditorFrame({ kind = 'editor', height, className = '', style, ...rest }: Props) {
  return <div {...rest} className={`${kind === 'field' ? 'field overflow-hidden px-0' : `${kind}-frame`} ${className}`} style={height === undefined ? style : { height, ...style }} />
}
