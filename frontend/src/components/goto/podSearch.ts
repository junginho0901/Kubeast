import { client } from '@/services/api/client'
import type { PodListRow, PodPage } from '@/services/api/types'
import { PODS_SHOWN } from './sources'

/**
 * The pods whose name matches the typed text, as the Pods list's own search finds them: the server answers from the pod
 * index it already keeps, so a read here asks the API server for nothing. The refusal is this window's to say (`ownsRefusal`),
 * not the page behind it. Asking with no namespace list lets the server narrow to the namespaces the person may read, however many.
 */
export async function readPods(q: string, signal?: AbortSignal): Promise<PodListRow[]> {
  const params: Record<string, string | number> = { q, offset: 0, limit: PODS_SHOWN }
  const { data } = await client.get<PodPage>('/cluster/pods/page', { params, signal, ownsRefusal: true, listStatus: false })
  return data.items
}
