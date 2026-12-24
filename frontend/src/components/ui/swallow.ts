import type { MouseEvent } from 'react'

// Swallows the second press, a form's submit and a row's own click while the control is loading
export function swallow(e: MouseEvent) {
  e.preventDefault()
  e.stopPropagation()
}
