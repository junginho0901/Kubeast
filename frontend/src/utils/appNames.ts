import type { ResourceGraphGroupName } from '@/services/api'
import i18next from 'i18next'

// The names of the boxes of a grouping by application or by a label, for every screen that shows them.

// The keys of the two boxes that hold what has no key of its own: parentheses cannot be in a label value, and an
// application's key always holds a "/".
export const NO_GROUP = '(none)'
export const NOT_READ = '(not read)'

// appLabels: the name each application of an answer is shown by. Those sharing a name, and only those, say which they
// are. Only the answer's own applications are compared, so a label never tells of one the person was not given.
export function appLabels(names: Record<string, ResourceGraphGroupName> | undefined): Record<string, string> {
  const times = new Map<string, number>()
  for (const a of Object.values(names ?? {})) times.set(a.name, (times.get(a.name) ?? 0) + 1)
  return Object.fromEntries(Object.entries(names ?? {}).map(([key, a]) => {
    if ((times.get(a.name) ?? 0) < 2) return [key, a.name]
    const which = a.source === 'argocd' ? a.installation || 'Argo CD' : a.namespace || 'cluster-scoped'
    return [key, `${a.name} (${which})`]
  }))
}

// the mark an application was told from
export function appSourceText(source: ResourceGraphGroupName['source']): string {
  if (source === 'argocd') return 'Argo CD'
  if (source === 'helm') return 'Helm'
  return `app.kubernetes.io/${source}`
}

const word = (key: string, fallback: string): string => i18next.t(key, { defaultValue: fallback })

// groupValue: what a box of this key is called, after the basis's own word
export function groupValue(key: string, groupBy: string, labels: Record<string, string> = {}): string {
  if (key === NOT_READ) return word('resourceGraph.appGroup.notRead', 'Not read')
  if (key === NO_GROUP) return groupBy === 'app' ? word('resourceGraph.appGroup.noApplication', 'No application') : word('resourceGraph.appGroup.noLabel', 'No label')
  return groupBy === 'app' ? labels[key] ?? key : key
}

// groupText: a box's whole title. The boxes of what has no key are named by themselves.
export function groupText(key: string, groupBy: string, labels: Record<string, string> = {}): string {
  const value = groupValue(key, groupBy, labels)
  if (groupBy === 'none' || key === NO_GROUP || key === NOT_READ) return value
  const fallback = groupBy === 'namespace' ? 'Namespace' : groupBy === 'node' ? 'Node' : groupBy === 'app' ? 'Application' : groupBy
  return `${word(`resourceGraph.groupBy.${groupBy}`, fallback)}: ${value}`
}
