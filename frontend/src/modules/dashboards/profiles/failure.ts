import { errorText } from '../variableState'

/**
 * What a failed read of the Profiles screen says: the server's own words when it wrote some (a refused permission, the
 * per-minute limit, a range past the store's longest), else the client's. Null when nothing failed.
 */
export function profileFailure(errors: unknown[]): string | null {
  const first = errors.find((e) => e !== null && e !== undefined && e !== false)
  return first === undefined ? null : errorText(first)
}
