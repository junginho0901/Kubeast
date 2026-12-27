// Whether a stored header may follow a change of address, as auth-service and ai-service answer it
// (storeAddress.cases.json holds them equal; services/pkg/cluster SameStoreOrigin).
const KIND_PREFIX = /^(loki|victorialogs|tempo|jaeger|victoriatraces)\+/

function originOf(address: string): string | null {
  const m = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/([^/?#]*)/.exec(address.trim().replace(KIND_PREFIX, ''))
  if (!m || m[2].includes('@')) return null
  const scheme = m[1].toLowerCase()
  const authority = /^(?:\[([^\]]*)\]|([^:[\]]*))(?::(\d*))?$/.exec(m[2])
  if (!authority) return null
  // ASCII only: a letter outside it that folds to an ASCII one names another host
  const host = (authority[1] ?? authority[2]).replace(/\.+$/, '').replace(/[A-Z]/g, (c) => c.toLowerCase())
  const port = authority[3] ? String(Number(authority[3])) : ({ http: '80', https: '443' } as Record<string, string>)[scheme] ?? ''
  return host ? JSON.stringify([scheme, host, port]) : null
}

export function sameStoreOrigin(a: string, b: string): boolean {
  const first = originOf(a)
  return first !== null && first === originOf(b)
}

// A stored header and a new address at another scheme, host or port: the header is not sent there unless it is entered
// again. An empty stored address counts as another one.
export function authWouldMove(before: string, after: string, stored: boolean): boolean {
  const next = after.trim()
  return stored && next !== '' && next !== before.trim() && !sameStoreOrigin(before, next)
}
