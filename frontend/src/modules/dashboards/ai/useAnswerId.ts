import { useRef } from 'react'

import { newAnswerId } from './feedback'

/** A new id for each answer: the same while the answer stands, another when `signal` says a new one came. */
export function useAnswerId(signal: string): string {
  const held = useRef({ signal, id: newAnswerId() })
  if (held.current.signal !== signal) held.current = { signal, id: newAnswerId() }
  return held.current.id
}
