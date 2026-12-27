// k8s-service's code on the 502 of a registered cluster whose API server refuses the credentials Kubeast holds for it.
export const CLUSTER_CREDENTIALS_REFUSED = 'cluster_credentials_refused'

export const isClusterCredentialsRefused = (error: unknown): boolean =>
  (error as { response?: { data?: { code?: unknown } } } | null | undefined)?.response?.data?.code === CLUSTER_CREDENTIALS_REFUSED
