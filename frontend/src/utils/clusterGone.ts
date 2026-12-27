/** k8s-service's 404 for a cluster it no longer knows, told apart from a 404 that answers about an object or a feature. */
export const isClusterGone = (error: unknown): boolean => {
  const response = (error as { response?: { status?: number; data?: { detail?: unknown } } } | null)?.response
  return response?.status === 404 && response.data?.detail === 'cluster not found'
}
