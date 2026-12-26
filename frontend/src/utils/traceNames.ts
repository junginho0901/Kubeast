// The attribute a TraceQL query written by a screen filters a namespace by. The server says each cluster's own
// (features.traceStore.namespaceAttribute); where it says none the usual name is written, which may not be the cluster's.

const USUAL = 'k8s.namespace.name'
// the server's rule for a trace attribute name (pkg/cluster/labelnames.go)
export const PLAIN_ATTRIBUTE = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/

export function traceNamespaceKey(said?: string): string {
  return `resource.${said && PLAIN_ATTRIBUTE.test(said) ? said : USUAL}`
}
