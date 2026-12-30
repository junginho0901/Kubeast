import { failureText } from '@/utils/failureText'

// What the server said when it refused a cluster access read or change (its reason in `detail`), else the request's
// own error; null without an error.
export function refusalText(err: unknown): string | null {
  return err ? failureText(err) : null
}

// A refused addon change: the server's reason, and the keys it names as not held.
export function addonRefusalText(err: unknown): string | null {
  const missing = (err as { response?: { data?: { missing?: unknown } } } | null | undefined)?.response?.data?.missing
  const reason = refusalText(err)
  return reason && Array.isArray(missing) && missing.length ? `${reason} (${missing.join(', ')})` : reason
}
