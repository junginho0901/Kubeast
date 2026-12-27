import { afterEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c1' }) }))
vi.mock('./panel/useSources', () => {
  const source = {
    labelNames: async () => ({ items: [], truncated: false, failed: 'boom' }),
    metrics: async () => ({ items: [], truncated: false }),
    labelValues: async () => ({ items: [], truncated: false }),
  }
  return { useBuilderSources: () => ({ source, completion: {} }) }
})
vi.mock('@/hooks/useObsSources', () => ({ useObsSources: () => ({ metrics: { state: 'unknown', choices: [] } }) }))

import VariableAiDraft from '../ai/VariableAiDraft'
import VariableEditor from './VariableEditor'

// The variable editor tells the AI draft whether the names are still on the way and how their read ended.

afterEach(() => fakeUnmount())

describe('what the AI draft of the variable form is told of the names', () => {
  it('is that they are being read, then why they could not be', async () => {
    const draw = () => fakeRender(() => VariableEditor({ otherNames: [], cluster: 'c1', onApply: vi.fn(), onClose: vi.fn() }))
    const ai = () => elementsOf(draw(), (_p, type) => type === VariableAiDraft)[0].props as { ensure: () => void; reading: boolean; labelRead: { failed?: string } }
    expect(ai().reading).toBe(false)
    ai().ensure()
    expect(ai().reading).toBe(true)
    await new Promise((r) => setTimeout(r, 0))
    expect(ai().reading).toBe(false)
    expect(ai().labelRead.failed).toBe('boom')
    // the next press reads a failed list again
    ai().ensure()
    expect(ai().reading).toBe(true)
  })
})
