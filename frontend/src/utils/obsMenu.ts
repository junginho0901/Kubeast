import type { MenuSwitch } from '@/modules/contract'
import type { ObsSources } from '@/utils/obsSources'

// The menu switches that follow a cluster's data sources. A line shows only while its source is on: an answer that has
// not come in is unknown and hides it. Logs and traces also need the read permission of the person.
export function obsMenuSwitches(s: ObsSources): Pick<Record<MenuSwitch, boolean>, 'obsAny' | 'obsMetrics' | 'obsLogs' | 'obsTraces' | 'obsProfiles'> {
  const obsMetrics = s.metrics.state === 'on'
  const obsLogs = s.logs.state === 'on' && s.logs.readable
  const obsTraces = s.traces.state === 'on' && s.traces.readable
  const obsProfiles = s.profiles.state === 'on' && s.profiles.readable
  return { obsAny: obsMetrics || obsLogs || obsTraces, obsMetrics, obsLogs, obsTraces, obsProfiles }
}

// The lines that follow more than one source. Service map: the install's call graph is on and a metrics store reads it.
// Coverage: some store is there and the person's grant holds no namespace limit (the screen's own `limited` rule, so no
// line leads to a screen that says it is off). Data sources: the person may list clusters, whose stores the Admin
// clusters page keeps; with chart alerting.mode b the Admin group's line to Admin → Data sources stands in its place.
export function obsLineSwitches(s: ObsSources, o: { namespaceLimited: boolean; canListClusters: boolean; alertingB?: boolean }): Pick<Record<MenuSwitch, boolean>, 'obsCalls' | 'obsCoverage' | 'obsStores' | 'alertTargets'> {
  return {
    obsCalls: s.callGraph === 'on' && s.metrics.state === 'on',
    obsCoverage: obsMenuSwitches(s).obsAny && !o.namespaceLimited,
    obsStores: o.canListClusters && !o.alertingB,
    alertTargets: o.canListClusters && !!o.alertingB,
  }
}
