// The request config of a write that names its cluster. Without one the client's interceptor adds the selected cluster.
export const toCluster = (cluster?: string) => (cluster ? { params: { cluster } } : undefined)
