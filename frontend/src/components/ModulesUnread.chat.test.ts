import { createElement } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from '@/testing/renderMarkup'

// The line that says the features could not be read is told to the floating chat too.

const seen = vi.hoisted(() => ({ layers: [] as unknown[] }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (input: unknown) => { seen.layers.push(input ?? null) } }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (_k: string, o?: { defaultValue?: string; reason?: string }) => (o?.defaultValue ?? _k).replace('{{reason}}', o?.reason ?? '') }) }))

import { ModulesUnread } from './ModulesUnread'

describe('ModulesUnread', () => {
  it('tells the chat the sentence on screen', () => {
    seen.layers.length = 0
    const error = Object.assign(new Error('x'), { response: { status: 502, data: { detail: 'features down' } } })
    const html = renderToStaticMarkup(createElement(ModulesUnread, { error }))
    expect(html).toContain('features down')
    expect(seen.layers.at(-1)).toMatchObject({ summary: 'Could not read which features are on: features down', data: { notice: 'modules_unread', features_failed: { status: 502, reason: 'features down' } } })
  })
  it('tells nothing with no failure', () => {
    seen.layers.length = 0
    renderToStaticMarkup(createElement(ModulesUnread, {}))
    expect(seen.layers.every((l) => l === null)).toBe(true)
  })
})
