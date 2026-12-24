export type RefreshState = 'off' | 'paused' | 'fetching' | 'ok' | 'delayed' | 'error'

/**
 * The state the refresh dot shows: nothing without a refresh, paused when the viewer paused it, fetching while reads are
 * on their way, then by how many reads in a row failed (one is delayed, two or more is an error).
 */
export function refreshState({ refresh, paused, busy, failures }: { refresh: string; paused: boolean; busy: boolean; failures: number }): RefreshState {
  if (refresh === '') return 'off'
  if (paused) return 'paused'
  if (failures >= 2) return 'error'
  if (failures === 1) return 'delayed'
  return busy ? 'fetching' : 'ok'
}

/** The failures in a row after one refresh settled: one more when a read of it failed, none when every read worked. */
export const failuresAfter = (before: number, anyFailed: boolean): number => (anyFailed ? before + 1 : 0)
