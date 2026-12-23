/** A size as people read it (B, KB, MB, GB, TB). */
export function estimateBytes(n: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let v = n
  let i = 0
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++ }
  return i === 0 ? `${v} B` : `${v.toFixed(1)} ${units[i]}`
}

/** Whether a failed estimate read means the store does not serve it (the answer is hidden then). */
export const estimateNotServed = (err: unknown): boolean => (err as { response?: { status?: number } } | null | undefined)?.response?.status === 404
