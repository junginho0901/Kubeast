// The words around the sign-in page's logo: Kubernetes resources, as the console names them (English in every
// locale): the ones people open most.
const words = (names: string[]) => names.map((text) => ({ id: text, text }))

export const LOGIN_WORDS = words([
  'Pods',
  'Deployments',
  'StatefulSets',
  'DaemonSets',
  'Services',
  'Ingress',
  'ConfigMaps',
  'Secrets',
  'Jobs',
  'CronJobs',
  'Nodes',
  'Namespaces',
])
