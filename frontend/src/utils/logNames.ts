// The label names a log query written by a screen uses for a namespace, a pod and a container. The server says them for each
// cluster (features.logSearch.labels: names only, never a value); this is the one place that reads them.

import type { ClusterFeatures } from '@/services/api/types'

/** "" = the server gave no name a selector may use: nothing is written with it. */
export interface LogNames {
  namespace: string
  pod: string
  container: string
  // the pod's name where it is structured metadata (pod is then ""): for a filter after the selector only
  podMetadata?: string
}

/** A server that does not say the names (an older one, during an upgrade): the names the screens always wrote. */
export const PLAIN_LOG_NAMES: LogNames = { namespace: 'namespace', pod: 'pod', container: 'container' }

/** No name to write with: the server said none, or the features that would say are not in. */
export const NO_LOG_NAMES: LogNames = { namespace: '', pod: '', container: '' }

export function logNamesOf(features: Pick<ClusterFeatures, 'logSearch'> | null | undefined): LogNames {
  const said = features?.logSearch?.labels
  if (!said) return PLAIN_LOG_NAMES
  return { namespace: said.namespace ?? '', pod: said.pod ?? '', container: said.container ?? '', ...(said.pod_metadata ? { podMetadata: said.pod_metadata } : {}) }
}
