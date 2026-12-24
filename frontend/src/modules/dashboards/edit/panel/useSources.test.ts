import { afterEach, describe, expect, it, vi } from 'vitest'
import { fakeRender, fakeUnmount } from '@/testing/fakeHooks'

const made = vi.hoisted(() => [] as { cluster: string; maxReads: number }[])

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
const client = vi.hoisted(() => ({}))
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => client }))
vi.mock('../../explore/useCompletionSource', () => ({ useCompletionSource: () => ({}) }))
vi.mock('../builder/source', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../builder/source')>()),
  builderSource: (o: { cluster: string; maxReads: number }) => { made.push({ cluster: o.cluster, maxReads: o.maxReads }); return {} },
  cachedRead: () => async () => ({}),
}))

import { EDITOR_BUILDER_READS, EDITOR_PREVIEW_AUTO_READS, useBuilderSources } from './useSources'

// The builder's reads of the store in one opening of the editor are held to a number in code, not only named in a comment.

afterEach(() => { fakeUnmount(); made.length = 0 })

describe('the editor builder sources', () => {
  it('count 14 reads of the store, and the preview takes 4 on its own', () => {
    expect(EDITOR_BUILDER_READS).toBe(14)
    expect(EDITOR_PREVIEW_AUTO_READS).toBe(4)
  })

  it('are made with that number for the cluster, once for as long as the cluster stays', () => {
    fakeRender(() => useBuilderSources('c1'))
    fakeRender(() => useBuilderSources('c1'))
    expect(made).toEqual([{ cluster: 'c1', maxReads: EDITOR_BUILDER_READS }])
  })
})
