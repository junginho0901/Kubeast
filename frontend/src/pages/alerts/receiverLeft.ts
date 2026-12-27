// The receiver objects whose Secret may be left: a delete that left it or got no answer, and a new object's save that got
// no answer. Kept in this tab only (sessionStorage) and dropped when another person is read (personStorage.ts): the
// cluster and the object's address, never a typed value.

export interface LeftSecret {
  cluster: string
  namespace: string
  name: string
  resourceVersion: string
  // a new object's save that got no answer, at this time: only a list read since can say the object is not there
  made?: number
}

export const LEFT_KEY = 'kubeast.alerts.receivers.left'
const LEFT_MAX = 20

export const sameLeft = (a: LeftSecret, b: Pick<LeftSecret, 'cluster' | 'namespace' | 'name'>): boolean => a.cluster === b.cluster && a.namespace === b.namespace && a.name === b.name

/** The list with `item` first, once, at most LEFT_MAX long. */
export const withLeft = (list: LeftSecret[], item: LeftSecret): LeftSecret[] => [item, ...list.filter((x) => !sameLeft(x, item))].slice(0, LEFT_MAX)

export function readLeft(): LeftSecret[] {
  try {
    const list: unknown = JSON.parse(window.sessionStorage.getItem(LEFT_KEY) ?? '[]')
    return Array.isArray(list) ? list.filter((x): x is LeftSecret => !!x && [x.cluster, x.namespace, x.name, x.resourceVersion].every((v) => typeof v === 'string')) : []
  } catch {
    return []
  }
}

export function writeLeft(list: LeftSecret[]): void {
  try {
    window.sessionStorage.setItem(LEFT_KEY, JSON.stringify(list))
  } catch {
    // a full or blocked store: the screen holds them while it is open
  }
}
