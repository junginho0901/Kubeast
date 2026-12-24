import type { ImgHTMLAttributes } from 'react'
import { useBrandIcon } from '@/utils/colorMode'

// The product icon: public/icon.svg, in the accent's colour in a mode with one.
export default function BrandIcon({ alt = '', ...props }: ImgHTMLAttributes<HTMLImageElement>) {
  const src = useBrandIcon()
  return <img src={src} alt={alt} {...props} />
}
