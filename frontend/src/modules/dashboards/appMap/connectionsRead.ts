import { api } from '@/services/api'
import { client } from '@/services/api/client'
import { connsOfHubble, connsOfNfm, type ConnSet, type ConnSource, type FlowAnswer, type Self } from './connections'
import { errorText } from '../variableState'
import { zonesOfNodes } from './zones'

// The reads of the App map's connections. Each is made by a press of a button and by nothing else (the server writes an audit
// row for every one and holds each person to a number a minute), never when the screen opens or comes back to the foreground.

export const HUBBLE_SINCE = '15m'
export const NFM_RANGE = '1h'

/** The connections of the app's pods from the source; `nodes` asks the server to name the node of each end it may (Hubble only). */
/** Whether an error is a read that was ended on purpose (the screen left, another app chosen): not a failure to tell. */
export const isCancelled = (e: unknown): boolean => {
  const x = e as { name?: string; code?: string } | null
  return x?.name === 'CanceledError' || x?.name === 'AbortError' || x?.code === 'ERR_CANCELED'
}

export async function readConnections(source: ConnSource, self: Self, nodes: boolean, signal?: AbortSignal): Promise<ConnSet> {
  if (source === 'hubble') {
    // the server's answer, with the node it adds to an end (api.getNetworkFlows types it without)
    const res = (await api.getNetworkFlows(self.namespace, { kind: self.kind, name: self.name, since: HUBBLE_SINCE, nodes }, signal)) as unknown as FlowAnswer
    return connsOfHubble(res, self)
  }
  return connsOfNfm(await api.getNetworkTopFlows(self.namespace, { kind: self.kind, name: self.name, view: 'cluster', metric: 'DATA_TRANSFERRED', range: NFM_RANGE }, signal), self)
}

export interface ZoneMap {
  // node name → zone; null when the nodes could not be read
  zones: Map<string, string> | null
  // the person may not read the nodes (a grant limited to namespaces): zones stay unknown, and the screen says why
  refused: boolean
  // another failure, with its reason
  failed: string
}

/** The nodes' zones, read as the person; a refusal is this read's own (no banner on the screens behind). */
export async function readZoneMap(signal?: AbortSignal): Promise<ZoneMap> {
  try {
    const { data } = await client.get('/cluster/nodes', { listStatus: false as const, ownsRefusal: true as const, signal })
    return { zones: zonesOfNodes(Array.isArray(data) ? data : []), refused: false, failed: '' }
  } catch (e) {
    const status = (e as { response?: { status?: number } }).response?.status
    if (status === 403) return { zones: null, refused: true, failed: '' }
    throw e
  }
}

/** The zone read as part of a connections read: when the node list fails (not a refusal), the connections already read stay and the zones are said unread with the reason. */
export async function zonesKept(read: () => Promise<ZoneMap>): Promise<ZoneMap> {
  try {
    return await read()
  } catch (e) {
    // a read ended on purpose is no failure of the nodes: it goes on to end the whole read
    if (isCancelled(e)) throw e
    return { zones: null, refused: false, failed: errorText(e).slice(0, 200) }
  }
}
