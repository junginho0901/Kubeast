/** What a 409 cluster_not_compared says of a kubeconfig replacement; null for any other failure. */
export function notComparedOf(e: unknown): { unread: ('registered' | 'new')[]; registeredServer: string; newServer: string; registeredAs: string } | null {
  const res = (e as { response?: { status?: number; data?: Record<string, unknown> } } | null)?.response
  if (res?.status !== 409 || res.data?.code !== 'cluster_not_compared') return null
  const text = (v: unknown): string => (typeof v === 'string' ? v : '')
  const unread = Array.isArray(res.data.unread) ? res.data.unread : []
  return {
    unread: unread.filter((u): u is 'registered' | 'new' => u === 'registered' || u === 'new'),
    registeredServer: text(res.data.registered_server), newServer: text(res.data.new_server), registeredAs: text(res.data.registered_as),
  }
}
