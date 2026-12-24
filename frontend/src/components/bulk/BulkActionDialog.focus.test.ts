import { afterEach, describe, expect, it, vi } from 'vitest'
import { mount, type FakeNode, type Mounted } from '@/testing/renderTest'
import { act, createElement } from 'react'

// The confirm button goes away as a run starts and Stop as it ends: the focus follows to the button that is there.

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (_k: string, x: { defaultValue: string }) => x.defaultValue }), initReactI18next: { type: '3rdParty', init: () => undefined } }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'staging' }) }))
vi.mock('@/hooks/useAccessibleClusterSelection', () => ({ useClusterList: () => ({ data: [] }) }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: { gitops: {} }, isPlaceholderData: false }) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => undefined }))

import { client } from '@/services/api/client'
import { setCurrentClusterRef } from '@/services/clusterRef'
import { BulkActionDialog, type BulkHelpers } from './BulkActionDialog'

const helpers: BulkHelpers = { resourceType: () => 'jobs', argoApp: () => null, isSystem: () => false, parseReplicas: () => null, scalingHpa: () => null }

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
})

describe('the focus of a bulk run', () => {
  it('goes to Stop while it runs and to Close when it has ended', async () => {
    setCurrentClusterRef('staging')
    let answer = () => {}
    client.defaults.adapter = (config) => new Promise((resolve) => { answer = () => resolve({ data: {}, status: 200, statusText: '', headers: {}, config }) })
    // the window's focus trap asks the fake page for its controls; it has none to give
    Object.assign(Object.getPrototypeOf(document.createElement('div')), { querySelectorAll: () => [] })
    const targets = [{ namespace: 'shop', name: 'api', createdAt: '2026-12-01T00:00:00Z' }]
    mounted = await mount(createElement(BulkActionDialog, { helpers, action: 'restart', kind: 'Deployment', targets, onClose: () => undefined }))
    const m = mounted
    const focused: string[] = []
    const proto = Object.getPrototypeOf(document.createElement('div')) as { focus: () => void }
    const was = proto.focus
    proto.focus = function (this: FakeNode) { if (this.attributes['data-testid']) focused.push(this.attributes['data-testid']) }
    try {
      await m.change(m.find('bulk-type-count'), '1')
      await m.click(m.find('bulk-confirm'))
      expect(focused.at(-1)).toBe('bulk-stop')
      await act(async () => { answer() })
      await m.settle()
      expect(focused.at(-1)).toBe('bulk-close')
    } finally {
      proto.focus = was
    }
  })
})
