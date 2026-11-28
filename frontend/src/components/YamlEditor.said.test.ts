import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import YamlEditor from './YamlEditor'

// D5 VoiceOver: after Apply the focus moves to Edit and "Edit button" was all that was heard. "Applied" (a status) and
// a refusal (an alert) were each a new element made with its words, which VoiceOver did not read, and the move of the
// focus spoke over them. Two regions under the hints are there before their words and take them once the focus has
// moved; the toast and the lines that show the same words are hidden from assistive technology, so nothing is read
// twice. The server renderer keeps no state: the editor's state is set by the order of its useState calls.

const SLOT = { applying: 2, error: 3, success: 4, focusNext: 8 }
const state = vi.hoisted(() => ({ next: 0, initial: {} as Record<number, unknown> }))
vi.mock('react', async (original) => {
  const real = await original<typeof import('react')>()
  return {
    ...real,
    useState: (initial: unknown) => {
      const slot = state.next++
      return [slot in state.initial ? state.initial[slot] : initial, () => {}]
    },
  }
})
vi.mock('@/components/monaco/CodeEditor', () => ({ default: () => null }))

const LABELS = { title: 't', refresh: 'r', copy: 'c', edit: 'e', apply: 'a', applying: 'ing', cancel: 'x', loading: 'l', error: 'err', readonly: 'ro', editHint: 'h', applied: 'Applied', refreshing: 'f' }

type Toast = { type: 'success' | 'error'; message: string } | null
function render(set: Record<number, unknown>, props: { toast?: Toast; showInlineApplied?: boolean; isLoading?: boolean } = {}) {
  state.next = 0
  state.initial = set
  const Grab = () => YamlEditor({ value: 'a: 1\n', canEdit: true, isLoading: false, labels: LABELS, ...props }) as ReactElement
  return renderToStaticMarkup(createElement(Grab))
}
const region = (html: string, role: 'status' | 'alert') =>
  html.match(new RegExp(`<p class="sr-only" role="${role}" data-testid="yaml-result-${role}">([^<]*)</p>`))?.[1]

describe('YamlEditor says what an Apply came to once the focus has moved', () => {
  beforeEach(() => {
    state.initial = {}
  })

  it('has both regions, empty, before anything is applied', () => {
    const html = render({})
    expect([region(html, 'status'), region(html, 'alert')]).toEqual(['', ''])
  })

  it('says a saved Apply in the status region only after the focus went to Edit', () => {
    const toast: Toast = { type: 'success', message: 'Applied' }
    expect(region(render({ [SLOT.focusNext]: 'edit' }, { toast }), 'status')).toBe('')
    expect(region(render({ [SLOT.applying]: true }, { toast }), 'status')).toBe('')
    const moved = render({}, { toast })
    expect([region(moved, 'status'), region(moved, 'alert')]).toEqual(['Applied', ''])
  })

  it('says a refusal in the alert region after the focus went back to Apply', () => {
    const toast: Toast = { type: 'error', message: 'Apply failed: the field is immutable' }
    expect(region(render({ [SLOT.focusNext]: 'apply', [SLOT.error]: toast.message }, { toast }), 'alert')).toBe('')
    const moved = render({ [SLOT.error]: toast.message }, { toast })
    expect([region(moved, 'status'), region(moved, 'alert')]).toEqual(['', 'Apply failed: the field is immutable'])
  })

  it('says its own lines where no toast is given, and says them while a read keeps the focus from moving', () => {
    expect(region(render({ [SLOT.error]: 'refused' }), 'alert')).toBe('refused')
    expect(region(render({ [SLOT.success]: true }), 'status')).toBe('Applied')
    expect(region(render({ [SLOT.success]: true, [SLOT.focusNext]: 'edit' }, { isLoading: true }), 'status')).toBe('Applied')
  })

  it('hides the toast and the lines that show the same words from assistive technology', () => {
    const html = render({ [SLOT.error]: 'refused' }, { toast: { type: 'error', message: 'refused' } })
    expect(html).toMatch(/data-testid="yaml-apply-toast" data-type="error" aria-hidden="true"/)
    expect(html).toContain('<p class="text-xs text-red-400" aria-hidden="true">refused</p>')
    expect(html).not.toMatch(/role="(alert|status)"(?! data-testid="yaml-result-)/)
  })
})
