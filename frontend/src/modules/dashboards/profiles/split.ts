import type { ProfileFilter } from '../api'

/** The filter with one label set to one value: the pod and the service have fields of their own, any other label is a name=value. */
export function withLabelValue(f: ProfileFilter, by: string, value: string): ProfileFilter {
  if (by === 'pod') return { ...f, pod: value }
  if (by === 'service_name') return { ...f, service: value }
  return { ...f, labels: [...(f.labels ?? []).filter((l) => !l.startsWith(`${by}=`)), `${by}=${value}`] }
}
