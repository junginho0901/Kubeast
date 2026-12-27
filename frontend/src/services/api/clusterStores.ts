// A cluster's own stores (auth-service /clusters/{id}/stores): one row per store of a signal, the default first.
// The answer holds no header, only whether the store has one.

import { client } from './client'

export interface ClusterStore {
  signal: string
  name: string
  display_name?: string
  kind?: string
  url?: string
  service?: string
  tenant?: string
  cluster_value?: string
  scrape_interval?: string
  is_default: boolean
  auth: boolean
  created_at?: string
  updated_at?: string
}

export interface ClusterStoreList {
  items: ClusterStore[]
  // the most stores one signal of a cluster may have (the server's limit)
  maxPerSignal: number
}

export type StoreAuthRequest = { type: 'none' | 'bearer' | 'basic'; token?: string; username?: string; password?: string }

export interface ClusterStoreCreate {
  signal: string
  name: string
  kind: string
  display_name?: string
  url?: string
  service?: string
  tenant?: string
  cluster_value?: string
  scrape_interval?: string
  auth?: StoreAuthRequest
  is_default?: boolean
}

// nil leaves a field, an empty string clears url, service, tenant, cluster_value, scrape_interval and display_name
export interface ClusterStoreUpdate {
  display_name?: string
  kind?: string
  url?: string
  service?: string
  tenant?: string
  cluster_value?: string
  scrape_interval?: string
  auth?: StoreAuthRequest
  is_default?: boolean
  // the URL the form showed, sent with new credentials
  url_seen?: string
}

const base = (id: string) => `/clusters/${encodeURIComponent(id)}/stores`
const one = (id: string, signal: string, name: string) => `${base(id)}/${encodeURIComponent(signal)}/${encodeURIComponent(name)}`

export const clusterStoresApi = {
  list: async (id: string): Promise<ClusterStoreList> => {
    const { data } = await client.get(base(id))
    return { items: Array.isArray(data?.items) ? data.items : [], maxPerSignal: typeof data?.max_per_signal === 'number' ? data.max_per_signal : 0 }
  },
  create: async (id: string, body: ClusterStoreCreate): Promise<ClusterStore> => {
    const { data } = await client.post(base(id), body)
    return data
  },
  update: async (id: string, signal: string, name: string, body: ClusterStoreUpdate): Promise<ClusterStore> => {
    const { data } = await client.patch(one(id, signal, name), body)
    return data
  },
  remove: async (id: string, signal: string, name: string): Promise<void> => {
    await client.delete(one(id, signal, name))
  },
}
