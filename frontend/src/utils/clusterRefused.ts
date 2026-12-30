import i18n from 'i18next'

// k8s-service's code on the 502 of a registered cluster whose API server refuses the credentials Kubeast holds for it.
export const CLUSTER_CREDENTIALS_REFUSED = 'cluster_credentials_refused'

export const isClusterCredentialsRefused = (error: unknown): boolean =>
  (error as { response?: { data?: { code?: unknown } } } | null | undefined)?.response?.data?.code === CLUSTER_CREDENTIALS_REFUSED

// The words k8s-service writes where an error event of a log stream carries no code (clusterRefused.cases.json).
const REFUSED_WORDS = /^(?:cluster (\S+)|the cluster) refused Kubeast's credentials: /

export const refusalInTheirLanguage = (reason: string, cluster: string): string => {
  const said = REFUSED_WORDS.exec(reason)
  return said ? i18n.t('common.clusterCredentialsRefused', { cluster: said[1] ?? cluster }) : reason
}

/** A refusal that carries k8s-service's code and cluster, in the chosen language; another one in the server's words. */
export const refusedInTheirLanguage = (r: { reason: string; code?: string; cluster?: string }, cluster: string): string =>
  r.code === CLUSTER_CREDENTIALS_REFUSED ? i18n.t('common.clusterCredentialsRefused', { cluster: r.cluster ?? cluster }) : r.reason
