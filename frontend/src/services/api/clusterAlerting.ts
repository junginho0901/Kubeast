// Where Kubeast writes one cluster's alert rules and receivers (auth-service /clusters/{id}/alerting, chart
// alerting.mode b; 404 in the other modes). A PUT carries the whole document over the version the caller read.

import { client } from './client'

export interface ClusterAlertingSettings {
  write_target: string
  rule_namespace: string
  rule_label_key: string
  rule_label_value: string
  am_target: string
  am_namespace: string
  ruler_store: string
  // 0: the cluster has no settings of its own yet
  version: number
}

const path = (id: string) => `/clusters/${encodeURIComponent(id)}/alerting`

export const clusterAlertingApi = {
  get: async (id: string): Promise<ClusterAlertingSettings> => {
    const { data } = await client.get(path(id))
    return data
  },
  put: async (id: string, body: ClusterAlertingSettings): Promise<ClusterAlertingSettings> => {
    const { data } = await client.put(path(id), body)
    return data
  },
}
