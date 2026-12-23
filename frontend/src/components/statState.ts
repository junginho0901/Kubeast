/** The state in the address, if it is one the screen has; anything else (a link of another version, a typo) shows all. */
export function stateOf(raw: string | null, valid: readonly string[]): string | null {
  return raw !== null && valid.includes(raw) ? raw : null
}

/** The address's parameters with the state set, or dropped for null; the rest stays. */
export function withState(prev: URLSearchParams, state: string | null): URLSearchParams {
  const next = new URLSearchParams(prev)
  if (state === null) next.delete('state')
  else next.set('state', state)
  return next
}
