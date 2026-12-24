// Shaped after SEED Design's avatar and identity-placeholder (@seed-design/css 3.7.1, Apache-2.0).
import { useState, type HTMLAttributes } from 'react'
import { User } from '@/components/ui/icons'

const SIZES = { 20: 'h-5 w-5', 24: 'h-6 w-6', 32: 'h-8 w-8', 40: 'h-10 w-10', 48: 'h-12 w-12' } as const

type Props = HTMLAttributes<HTMLSpanElement> & {
  /** Read out; leave it out where the name is written beside the picture */
  name?: string
  src?: string
  /** A name whose first letter stands in for the missing picture */
  letter?: string
  size?: keyof typeof SIZES
}

export function Avatar({ name, src, letter, size = 32, className = '', ...rest }: Props) {
  const [broken, setBroken] = useState<string | null>(null)
  const picture = src && broken !== src ? src : null
  const initial = Array.from(letter?.trim() ?? '')[0]?.toUpperCase()
  return (
    <span {...rest} role={name ? 'img' : undefined} aria-label={name} aria-hidden={name ? undefined : true} className={`avatar ${SIZES[size]} ${className}`}>
      {picture ? (
        <img src={picture} alt="" className="h-full w-full object-cover" onError={() => setBroken(picture)} />
      ) : initial ? (
        // drawn by CSS so the letter never joins the text of the row or cell around it
        <span aria-hidden data-letter={initial} className={`font-semibold after:content-[attr(data-letter)] ${size < 32 ? 'text-xs' : 'text-sm'}`} />
      ) : (
        <User on aria-hidden className="h-3/5 w-3/5" data-placeholder="person" />
      )}
    </span>
  )
}
