// A card that does its thing when pressed and keeps no state (a suggestion, an example): .choice-card without aria-pressed.
import type { ButtonHTMLAttributes, Ref } from 'react'

export function ActionCard({ className = '', type = 'button', ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { ref?: Ref<HTMLButtonElement> }) {
  return <button {...rest} type={type} className={`choice-card ${className}`} />
}
