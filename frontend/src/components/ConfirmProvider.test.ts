import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { describe, expect, it, vi } from 'vitest'
import { firstFocus } from '@/utils/focusables'
import { ConfirmDialog } from './ConfirmProvider'

// D5 VoiceOver: "Unsaved YAML" opened on the title row's close button, and VoiceOver said "dialog, 5 items, Close
// button" and neither the title nor the message. A confirm now opens on Cancel and names its message as its description
// (W3C APG Dialog: a screen reader says the description with the title and the control that has the focus).

vi.mock('@/components/ui/DialogOverlay', () => ({ DialogOverlay: ({ children }: { children: ReactNode }) => children }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))

const render = (options: Parameters<typeof ConfirmDialog>[0]['options']) =>
  renderToStaticMarkup(createElement(ConfirmDialog, { options, onDone: () => {} }))

describe('a confirm window says what it asks', () => {
  it('describes the window by its message and marks Cancel as where the focus goes', () => {
    const html = render({ title: 'Unsaved YAML', message: 'You have unsaved YAML changes. Discard them?', confirmLabel: 'Discard', danger: true })
    const described = html.match(/<div role="alertdialog" aria-modal="true" aria-labelledby="[^"]+" aria-describedby="([^"]+)"/)?.[1]
    expect(described).toBeTruthy()
    expect(html).toContain(`<p id="${described}" class="text-base text-fg-neutral-muted whitespace-pre-line [overflow-wrap:anywhere]">You have unsaved YAML changes. Discard them?</p>`)
    expect(html.match(/<button[^>]*data-initial-focus=""[^>]*>([^<]*)<\/button>/)?.[1]).toBe('Cancel')
    expect(html.match(/data-initial-focus/g)).toHaveLength(1)
  })

  it('names no description when it has no message', () => {
    expect(render({ title: 'Change the model' })).not.toContain('aria-describedby')
  })

  it('opens on the marked Tab stop, else on the first', () => {
    const shown = () => [{}]
    const close = { name: 'Close', dataset: {}, tabIndex: 0, getClientRects: shown }
    const cancel = { name: 'Cancel', dataset: { initialFocus: '' }, tabIndex: 0, getClientRects: shown }
    const hidden = { name: 'Cancel', dataset: { initialFocus: '' }, tabIndex: 0, getClientRects: () => [] }
    const root = (...controls: object[]) => ({ querySelectorAll: () => controls }) as unknown as HTMLElement
    expect(firstFocus(root(close, cancel))).toBe(cancel)
    expect(firstFocus(root(close))).toBe(close)
    expect(firstFocus(root(close, hidden))).toBe(close)
  })
})
