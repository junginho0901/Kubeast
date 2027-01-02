import type { QueryClient, QueryKey } from '@tanstack/react-query'
import { api, type PodListRow, type PodPage, type PodPageParams } from './api'
import { untilRead } from './appReading'

// A poll sends the revision it holds: while no row it may see changed the server answers "unchanged" before it sorts anything, and the rows on hand stay.
// `ofWindow`: a drawer's read, whose refusal and failure the drawer says itself and the Pods list behind it does not hear.
export async function readPodPageSince(client: QueryClient, key: QueryKey, params: PodPageParams, ofWindow = false, signal?: AbortSignal): Promise<PodPage> {
  const held = client.getQueryData<PodPage>(key)
  const next = await untilRead(() => api.getPodPage({ ...params, revision: held?.revision || undefined }, ofWindow), stillReading, signal)
  if (!next.unchanged || !held) return next
  // the rows stand; only what the answer says of their age may have changed
  return held.read_at === next.read_at ? held : { ...held, read_at: next.read_at }
}

// A 202 carries no rows and is never kept as a page: the ones on hand stay while the application filter's table is read.
export const stillReading = (page: PodPage): boolean => !!page.reading

// How often a screen that follows a page of pods reads it again: less often past ten thousand pods, and listed rows (no revision) cost the cluster a list.
export function podPagePollEvery(page: PodPage | undefined): number | false {
  if (!page) return false
  if (!page.revision) return 30_000
  return page.stats.total > 10_000 ? 10_000 : 3_000
}

// Whether a pod's row differs between two pages. A pod in neither is one the rows cannot speak for: the drawer follows
// it on its own read of the object, which reads the answer again when the object's version moves (useDrawerFollowsRead),
// so the page's revision moving for other pods says nothing of it.
export function podRowChanged(before: PodListRow[] | undefined, after: PodListRow[] | undefined, pod: { namespace?: string; name: string }): boolean {
  const rowOf = (rows: PodListRow[] | undefined) => rows?.find((row) => row.name === pod.name && row.namespace === pod.namespace)
  const was = rowOf(before)
  const is = rowOf(after)
  if (!was && !is) return false
  return !was || !is || JSON.stringify(was) !== JSON.stringify(is)
}
