import { afterEach, describe, expect, it, vi } from 'vitest'

await vi.hoisted(async () => (await import('./fakeDom')).installFakeDom())

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import type { Panel } from '../model'
import { byTestId, walk, type FakeNode } from './fakeDom'
import TextPanel from './TextPanel'

let root: Root | null = null
afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
})

async function show(options: Record<string, unknown>): Promise<FakeNode> {
  const container = (document as unknown as { container: () => FakeNode }).container()
  root = createRoot(container as unknown as Element)
  const panel = { kind: 'text', options: { mode: 'code', content: '{\n  "a": "x",\n  "n": 12 # c\n}', ...options } } as Panel
  await act(async () => { root!.render(createElement(TextPanel, { panel, title: 't', result: { frames: [], moreSeries: 0, logs: [], logsTruncated: false } as never, fromMs: 0, toMs: 1 })) })
  return byTestId(container, 'text-panel') as FakeNode
}

describe('a text panel in code mode', () => {
  it('shows the text as it is for plaintext and as the default', async () => {
    const el = await show({})
    expect(el.attributes['data-language']).toBe('plaintext')
    expect(el.textContent).toBe('{\n  "a": "x",\n  "n": 12 # c\n}')
    expect(walk(el).some((n) => String(n.attributes.class ?? '').includes('notice-text'))).toBe(false)
  })

  it('colours strings, numbers and comments for a named language and keeps every character', async () => {
    const el = await show({ code: { language: 'JSON' } })
    expect(el.attributes['data-language']).toBe('json')
    expect(el.textContent).toBe('{\n  "a": "x",\n  "n": 12 # c\n}')
    const classes = walk(el).map((n) => String(n.attributes.class ?? ''))
    expect(classes.some((c) => c.includes('text-fg-positive-contrast'))).toBe(true)
    expect(classes.some((c) => c.includes('text-fg-warning-contrast'))).toBe(true)
  })

  it('numbers the lines when asked', async () => {
    const el = await show({ code: { showLineNumbers: true, language: 'yaml' } })
    expect(el.nodeName).toBe('OL')
    expect(walk(el).filter((n) => n.nodeName === 'LI')).toHaveLength(4)
    expect(el.textContent.startsWith('1{')).toBe(true)
  })
})
