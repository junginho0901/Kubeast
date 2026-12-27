// The one place a screen sends a screen-assist request. A server older than the screen refuses a field it does not know
// with 422, before any model is called: the request is then sent once more without the newer fields.

import { client } from '@/services/api/client'
import type { AssistAnswer } from './assist'

/** The body's fields an older server refuses. */
export const NEWER_FIELDS = ['facts', 'namespaces', 'namespaces_truncated', 'namespace_label', 'other_stores'] as const

export interface Notice {
  id: string
  args?: Record<string, string | number | string[]>
}

export type AssistReply = AssistAnswer & {
  // what the server's code saw, for the screen to put in words
  notices?: Notice[]
  // words the model wants more names for, of a list that was cut
  look_for?: { list: string; word: string }[]
  // the answer was cut at its length
  cut?: boolean
  // added here: the fields left out so an older server would take the request
  without?: readonly string[]
}

export type Send = (body: object, options: { cluster: string; timeout: number }) => Promise<AssistReply>

const send: Send = async (body, { cluster, timeout }) =>
  (await client.post<AssistReply>('/ai/screen-assist', body, { headers: { 'X-Cluster-Name': cluster }, timeout })).data

export async function postAssist(body: object, { cluster, timeout = 90_000, via = send }: { cluster: string; timeout?: number; via?: Send }): Promise<AssistReply> {
  try {
    return await via(body, { cluster, timeout })
  } catch (err) {
    const older: Record<string, unknown> = { ...body }
    const had = NEWER_FIELDS.filter((k) => k in older)
    if ((err as { response?: { status?: number } }).response?.status !== 422 || had.length === 0) throw err
    for (const k of had) delete older[k]
    return Object.assign(await via(older, { cluster, timeout }), { without: had })
  }
}

/** The notices of an answer, with the one for an answer cut at its length. */
export function serverNotices(a: AssistReply): Notice[] {
  return [...(a.cut ? [{ id: 'cut' }] : []), ...(Array.isArray(a.notices) ? a.notices.filter((n) => typeof n?.id === 'string') : [])]
}
