import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { markDialog } from './focusables'

type Heading = { id: string }
function root(inner: { dialog?: boolean; heading?: Heading; attrs?: Record<string, string> }) {
  const attrs: Record<string, string> = { ...inner.attrs }
  return {
    attrs,
    querySelector: (sel: string) => (sel.includes('role="dialog"') ? (inner.dialog ? {} : null) : (inner.heading ?? null)),
    setAttribute: (k: string, v: string) => { attrs[k] = v },
    getAttribute: (k: string) => attrs[k] ?? null,
  }
}

describe('a window straight in ModalOverlay is a dialog named by its heading', () => {
  it('sets role, aria-modal and labelledby to the heading, giving it an id', () => {
    const h: Heading = { id: '' }
    const r = root({ heading: h })
    markDialog(r as never)
    expect(r.attrs.role).toBe('dialog')
    expect(r.attrs['aria-modal']).toBe('true')
    expect(h.id).not.toBe('')
    expect(r.attrs['aria-labelledby']).toBe(h.id)
  })
  it('keeps a heading id it has, and a name already given', () => {
    const r = root({ heading: { id: 'mine' } })
    markDialog(r as never)
    expect(r.attrs['aria-labelledby']).toBe('mine')
    const named = root({ heading: { id: '' }, attrs: { 'aria-label': 'x' } })
    markDialog(named as never)
    expect(named.attrs['aria-labelledby']).toBeUndefined()
  })
  it('leaves a window that carries its own dialog alone, and the overlay calls it', () => {
    const r = root({ dialog: true })
    markDialog(r as never)
    expect(r.attrs.role).toBeUndefined()
    expect(readFileSync(join(__dirname, '../components/ui/DialogOverlay.tsx'), 'utf8')).toContain('if (el) markDialog(el, labelAtOpen.current)')
  })
  it('names a window with no heading by the label it is given, and the exec and node shell windows give one', () => {
    const r = root({})
    markDialog(r as never, 'Exec web-1')
    expect(r.attrs.role).toBe('dialog')
    expect(r.attrs['aria-label']).toBe('Exec web-1')
    expect(r.attrs['aria-labelledby']).toBeUndefined()
    const src = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8')
    expect(src('components/resource-detail/pod-terminal/PodTerminals.tsx')).toContain("label={tr('pod.exec.windowLabel'")
    expect(src('components/resource-detail/node-info/NodeActions.tsx')).toContain("label={tr('nodes.shell.windowLabel'")
  })
})
