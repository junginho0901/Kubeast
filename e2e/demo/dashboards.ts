import type { APIRequestContext } from '@playwright/test'

import { XRW } from './clip'

// The dashboards a clip makes for itself. Each clip uses a title of its own, so a leftover of a run that stopped
// half-way is found by it and nothing else is touched.

export async function removeDashboards(api: APIRequestContext, title: string) {
  const res = await api.get('/api/v1/dashboards', { headers: XRW, params: { q: title, limit: 100 } })
  if (!res.ok()) throw new Error(`list dashboards: ${res.status()} (is modules.dashboards.enabled on?)`)
  const items = ((await res.json()).items ?? []) as Array<{ id: string; title: string }>
  for (const d of items.filter((x) => x.title === title)) {
    const gone = await api.delete(`/api/v1/dashboards/${d.id}`, { headers: XRW })
    if (!gone.ok()) throw new Error(`delete dashboard ${title}: ${gone.status()}`)
  }
}

/** Makes a private dashboard and answers its id. */
export async function createDashboard(api: APIRequestContext, dashboard: object): Promise<string> {
  const res = await api.post('/api/v1/dashboards/', { headers: XRW, data: { dashboard, visibility: 'private' } })
  if (!res.ok()) throw new Error(`create dashboard: ${res.status()} ${await res.text()}`)
  return (await res.json()).dashboard.metadata.id as string
}

/** A built-in template's document under another title, over the last hour (the demo cluster keeps two). */
export async function fromTemplate(api: APIRequestContext, templateId: string, name: string, title: string) {
  const res = await api.get('/api/v1/dashboards/templates', { headers: XRW })
  if (!res.ok()) throw new Error(`list templates: ${res.status()}`)
  const found = ((await res.json()).items as Array<{ id: string; dashboard: { metadata: object; spec: object } }>).find((t) => t.id === templateId)
  if (!found) throw new Error(`no template ${templateId}`)
  const doc = found.dashboard
  return { ...doc, metadata: { ...doc.metadata, name, title }, spec: { ...doc.spec, time: { from: 'now-1h', to: 'now' } } }
}
