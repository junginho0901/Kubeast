import { afterEach, describe, expect, it, vi } from 'vitest'
import { ChatStreamManager } from './chatStreamManager'

describe('the screen time zone goes with a question', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it.each([
    ['AI Chat', {}],
    ['a JSON-body chat', { bodyJson: true, endpoint: '/api/v1/ai/sessions/{sessionId}/floating-chat' }],
  ])('%s sends it as X-Time-Zone', async (_name, options) => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => new Response('data: [DONE]\n\n'))
    vi.stubGlobal('window', globalThis)
    vi.stubGlobal('fetch', fetch)
    const manager = new ChatStreamManager(options)
    await manager.startSessionChat('s1', 'today?')
    const headers = fetch.mock.calls[0][1].headers as Record<string, string>
    expect(headers['X-Time-Zone']).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone)
  })
})
