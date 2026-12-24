import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { PodRbacTab } from './PodRbacTab'

// The tab's "Could not load RBAC data" notice, told to the floating chat with the status or refusal and the reason.

type Layer = { summary: string; data?: Record<string, any> } | null
const state = vi.hoisted(() => ({ query: { data: undefined as unknown, isLoading: false, error: null as unknown }, layer: null as unknown }))
vi.mock('@tanstack/react-query', () => ({ useQuery: () => state.query, keepPreviousData: (p: unknown) => p }))
vi.mock('@/services/api', () => ({ api: {} }))
vi.mock('@/services/useWatchChanges', () => ({ useWatchChanges: () => undefined }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (input: unknown) => { state.layer = input } }))

const tr = (_key: string, fallback: string, options?: Record<string, any>) => fallback.replace(/\{\{(\w+)\}\}/g, (_, n) => String(options?.[n] ?? ''))
const draw = (error: unknown, data?: unknown) => {
  state.query = { data, isLoading: false, error }
  state.layer = null
  const html = renderToStaticMarkup(createElement(PodRbacTab, { pod: { name: 'web-1', namespace: 'shop' }, tr }))
  return { html, layer: state.layer as Layer }
}
const err = (status: number, detail: string) => ({ response: { status, data: { detail } }, message: 'x' })

describe('Pod RBAC tab read failure', () => {
  beforeEach(() => { state.layer = null })

  it('a failed read says failed with its reason when no bindings were read', () => {
    const { html, layer } = draw(err(500, 'rbac read timed out'))
    expect(html).toContain('Could not load RBAC data')
    expect(layer?.summary).toContain('Could not load RBAC data')
    expect(layer?.data).toMatchObject({ kind: 'Pod', name: 'web-1', failed: { status: 500, reason: 'rbac read timed out' } })
  })

  it('a refusal says refused', () => {
    const { layer } = draw(err(403, 'pods/rbac is forbidden'))
    expect(layer?.data).toMatchObject({ refused: 'pods/rbac is forbidden' })
  })

  it('a read again that failed beside bindings already read says so next to them', () => {
    const { layer } = draw(err(500, 'late failure'), { service_account: { name: 'sa' }, role_bindings: [], cluster_role_bindings: [], errors: [] })
    expect(layer?.data).toMatchObject({ name: 'web-1', refresh_failed: { status: 500, reason: 'late failure' } })
  })
})
