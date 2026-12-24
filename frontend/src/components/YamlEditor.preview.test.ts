import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import YamlEditor from './YamlEditor'

// Preview changes sits beside Apply once the text differs from where the edit began, is not drawn without a preview to
// show, and leaves Apply alone. The server renderer keeps no state: the editor is held in edit mode, by the order of its
// useState calls (draft 0, editing 1, opened 7, previewing 11).
const state = vi.hoisted(() => ({ slot: 0, initial: {} as Record<number, unknown> }))
vi.mock('react', async (original) => {
  const real = await original<typeof import('react')>()
  return { ...real, useState: (initial: unknown) => { const slot = state.slot++; return [slot in state.initial ? state.initial[slot] : initial, () => {}] } }
})
vi.mock('@/components/monaco/CodeEditor', () => ({ default: () => null }))
import '@/i18n'

const LABELS = { title: 't', refresh: 'r', copy: 'c', edit: 'e', apply: 'APPLY', applying: 'a', cancel: 'x', loading: 'l', error: 'err', readonly: 'ro', editHint: 'h', applied: 'd', refreshing: 'f' }
const editor = (props: Record<string, unknown> = {}) => createElement(YamlEditor as never, { value: 'a: 1', canEdit: true, isLoading: false, labels: LABELS, ...props }) as ReactElement
const draw = (props?: Record<string, unknown>) => renderToStaticMarkup(editor(props))

beforeEach(() => { state.slot = 0; state.initial = { 1: true } })

describe('Preview changes in the YAML editor', () => {
  it('is not drawn when the window has no preview to show', () => {
    expect(draw()).not.toContain('yaml-preview-open')
  })

  it('is off while the text is where the edit began and on once it differs, and Apply stays on in both', () => {
    state.initial = { 1: true, 7: 'a: 1' }
    const same = draw({ renderPreview: () => null })
    expect(/<button[^>]*disabled=""[^>]*data-testid="yaml-preview-open"|<button[^>]*data-testid="yaml-preview-open"[^>]*disabled=""/.test(same)).toBe(true)
    state.slot = 0
    state.initial = { 1: true, 7: 'a: 0' }
    const changed = draw({ renderPreview: () => null })
    expect(/<button[^>]*data-testid="yaml-preview-open"[^>]*disabled=""/.test(changed) || /<button[^>]*disabled=""[^>]*data-testid="yaml-preview-open"/.test(changed)).toBe(false)
    expect(changed).toContain('APPLY')
    expect(/<button[^>]*disabled=""[^>]*>APPLY/.test(changed)).toBe(false)
  })

  it('gives the window the text a save would send, with tabs as the save makes them, and the text the edit began from', () => {
    const seen: unknown[] = []
    state.initial = { 0: 'a:\t1', 1: true, 7: 'a: 0', 11: true }
    draw({ renderPreview: (args: unknown) => { seen.push(args); return null } })
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({ text: 'a:  1', opened: 'a: 0', applying: false })
  })
})
