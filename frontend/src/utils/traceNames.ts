// The attribute a TraceQL query written by a screen filters a namespace by. The server says each cluster's own
// (features.traceStore.namespaceAttribute); where it says none the usual name is written, which may not be the cluster's.

const USUAL = 'k8s.namespace.name'
const PLAIN = /^[A-Za-z_][A-Za-z0-9_./-]*$/

export function traceNamespaceKey(said?: string): string {
  return `resource.${said && PLAIN.test(said) ? said : USUAL}`
}
