// The dot beside a cluster's name, from the health the registry stores (auth-service: healthy after a good check,
// unreachable after a failed Test) or a Test result just made.
// The line under the menu: red when the server does not answer /health, else the selected cluster's stored health (the
// stored value alone stays "healthy" when the service that checks it is down).
export function connectionState(of: { serverDown: boolean; listed: boolean; listFailed: boolean; health: string | undefined }): 'checking' | 'connected' | 'disconnected' | 'unknown' {
  if (of.serverDown) return 'disconnected'
  if (!of.listed && !of.listFailed) return 'checking'
  if (of.listFailed) return 'unknown'
  if (of.health === 'healthy') return 'connected'
  return of.health === 'unreachable' || of.health === 'unhealthy' || of.health === 'disconnected' ? 'disconnected' : 'unknown'
}

export function healthDotClass(status: string | undefined): string {
  if (status === 'healthy') return 'bg-mark-healthy'
  if (status === 'unreachable' || status === 'unhealthy' || status === 'disconnected') return 'bg-bg-critical-solid'
  return 'bg-bg-neutral-solid-muted'
}
