import { obsMenuSwitches } from '@/utils/obsMenu'
import type { ObsSources } from '@/utils/obsSources'
import type { Signal } from '../explore/ExplorePage'

export type Screen = Signal | 'profiles'

/** Whether a signal's screen has a source to read on the cluster, from the sources (the menu's own rule). */
export function signalOn(s: ObsSources, screen: Screen): boolean {
  const on = obsMenuSwitches(s)
  return screen === 'metrics' ? on.obsMetrics : screen === 'logs' ? on.obsLogs : screen === 'traces' ? on.obsTraces : on.obsProfiles
}
