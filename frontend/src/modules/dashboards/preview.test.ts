import { describe, expect, it } from 'vitest'

import { previewPath, previewShown } from '@/utils/draftPreview'
import { draftEnvelope, previewable } from './preview'

const doc = {
  apiVersion: 'kubeast.io/dashboards/v1alpha1', kind: 'Dashboard',
  metadata: { name: 'nodes', title: 'Nodes', scope: { cluster: '' } },
  spec: { time: { from: 'now-6h', to: 'now' }, panels: { a: { kind: 'text' } }, layout: { items: [{ panel: 'a', x: 0, y: 0, w: 24, h: 4 }] } },
}
const approval = (over: Record<string, unknown> = {}) => ({
  tool: 'dashboards_create', status: 'pending' as const, cluster: 'c1', created_at: '2026-12-11T09:00:00Z', args: { dashboard: doc, visibility: 'shared' }, ...over,
})

describe('the draft a waiting card holds', () => {
  it('is drawn as a dashboard with no id and no version, on the chat cluster where the document names none', () => {
    const e = draftEnvelope(approval())
    expect(e?.dashboard.metadata).toMatchObject({ id: '', version: 0, name: 'nodes', scope: { cluster: 'c1' } })
    expect(e?.visibility).toBe('shared')
    expect(e?.dashboard.spec.panels).toEqual(doc.spec.panels)
  })

  it('keeps the cluster the document names', () => {
    const named = { ...doc, metadata: { ...doc.metadata, scope: { cluster: 'c2' } } }
    expect(draftEnvelope(approval({ args: { dashboard: named } }))?.dashboard.metadata.scope.cluster).toBe('c2')
  })

  it('is private unless the card says shared', () => {
    expect(draftEnvelope(approval({ args: { dashboard: doc } }))?.visibility).toBe('private')
  })

  it('is none once decided, for another tool, or for a document with nothing to draw', () => {
    for (const status of ['approved', 'executed', 'failed', 'rejected', 'expired']) expect(draftEnvelope(approval({ status }))).toBeNull()
    expect(draftEnvelope(approval({ tool: 'dashboards_patch' }))).toBeNull()
    expect(draftEnvelope(approval({ args: {} }))).toBeNull()
    expect(draftEnvelope(approval({ args: { dashboard: {} } }))).toBeNull()
    expect(draftEnvelope(approval({ args: { dashboard: { ...doc, spec: { ...doc.spec, layout: undefined } } } }))).toBeNull()
    expect(draftEnvelope(approval({ args: { dashboard: { ...doc, spec: { ...doc.spec, panels: [] } } } }))).toBeNull()
  })

  it('previews only a waiting create', () => {
    expect(previewable('dashboards_create', 'pending')).toBe(true)
    expect(previewable('dashboards_create', 'executed')).toBe(false)
    expect(previewable('dashboards_patch', 'pending')).toBe(false)
  })
})

describe('the Preview link on a card', () => {
  const on = { names: ['console', 'dashboards'], known: true }
  const reads = (perm: string, cluster: string) => perm === 'resource.dashboard.read' && cluster === 'c1'

  it('is shown for a waiting create while the module is on and the person reads dashboards on the cluster', () => {
    expect(previewShown('dashboards_create', 'pending', on, reads, 'c1')).toBe(true)
  })

  it('is hidden without any one of those: the module, its list, the grant, the tool, the waiting', () => {
    expect(previewShown('dashboards_create', 'pending', { names: ['console'], known: true }, reads, 'c1')).toBe(false)
    expect(previewShown('dashboards_create', 'pending', { names: ['dashboards'], known: false }, reads, 'c1')).toBe(false)
    expect(previewShown('dashboards_create', 'pending', on, reads, 'c2')).toBe(false)
    expect(previewShown('dashboards_patch', 'pending', on, reads, 'c1')).toBe(false)
    expect(previewShown('dashboards_create', 'executed', on, reads, 'c1')).toBe(false)
  })

  it('opens the address the module serves', () => {
    expect(previewPath('a b')).toBe('/dashboards/preview/a%20b')
  })
})
