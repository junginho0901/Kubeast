import type { TFunction } from 'i18next'

// The server's two warnings about how a metrics store is registered (services/pkg/storeurl), known by how they begin and
// said in the screen's language. Any other warning is shown as it came.
const KNOWN = [
  ['this metrics store is a Service: ', 'storeWarnings.service'],
  ['This store holds several clusters and this cluster has no cluster value', 'storeWarnings.mixed'],
] as const

export function storeWarningText(t: TFunction, warning: string): string {
  const known = KNOWN.find(([start]) => warning.startsWith(start))
  return known ? t(known[1], { defaultValue: warning }) : warning
}
