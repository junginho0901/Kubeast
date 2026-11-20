// A cluster's log store Service as Edit cluster takes it: namespace/[https:]service:port[/path], the form the server
// checks (services/pkg/cluster ParseLogSearchService). It is read through the cluster's API server, which sends no
// Authorization header on, and a URL comes before it, so the dialog asks for one of the two and no credentials with it.
export const LOG_STORE_SERVICE_RE = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?\/(https:)?[a-z0-9]([-a-z0-9]*[a-z0-9])?:[0-9]{1,5}(\/[A-Za-z0-9._~-]+)*$/

export type LogStoreServiceProblem = 'invalid' | 'withUrl' | 'withAuth' | null

export function logStoreServiceProblem(service: string, url: string, authType: string): LogStoreServiceProblem {
  const s = service.trim()
  if (s === '') return null
  if (!LOG_STORE_SERVICE_RE.test(s)) return 'invalid'
  if (url.trim() !== '') return 'withUrl'
  if (authType === 'bearer' || authType === 'basic') return 'withAuth'
  return null
}
