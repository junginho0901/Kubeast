import { client } from '@/services/api/client'
import type { PinItem } from '../../logview/pins'
import type { ViewEnvelope, ViewList, ViewState, Visibility } from './savedViews'

// The saved views of dashboards-service. A write asks resource.dashboard.write on the view's cluster and leaves a
// dashboard.saved_view.* audit row (the title, signal, cluster and the size of the state, never the state).
export const savedViewsApi = {
  // a read made when the list is opened, never before
  list: async (p: { cluster: string; signal: string }, signal?: AbortSignal): Promise<ViewList> => {
    const { data } = await client.get('/dashboards/saved-views', { params: p, signal })
    return data
  },
  // the log pins of a cluster: the caller's own set and the shared ones, with their state (read once when the filter list is opened)
  pinsList: async (cluster: string, signal?: AbortSignal): Promise<{ items: PinItem[] }> => {
    const { data } = await client.get('/dashboards/saved-views', { params: { cluster, pins: true }, signal })
    return data
  },
  // PATCH: the state of one's own set (its title follows its visibility on the server)
  update: async (id: string, body: { state: unknown }): Promise<ViewEnvelope> => {
    const { data } = await client.patch(`/dashboards/saved-views/${encodeURIComponent(id)}`, body)
    return data
  },
  get: async (id: string): Promise<ViewEnvelope> => {
    const { data } = await client.get(`/dashboards/saved-views/${encodeURIComponent(id)}`)
    return data
  },
  // POST: one audit row (dashboard.saved_view.create)
  create: async (body: { cluster: string; signal: string; title: string; visibility: Visibility; state: ViewState | unknown }): Promise<ViewEnvelope> => {
    const { data } = await client.post('/dashboards/saved-views', body)
    return data
  },
  // DELETE: its owner only, one audit row (dashboard.saved_view.delete)
  remove: async (id: string): Promise<void> => {
    await client.delete(`/dashboards/saved-views/${encodeURIComponent(id)}`)
  },
}
