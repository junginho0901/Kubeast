import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { draftKey, handOverLiveDraft, loadDraft, saveDraft, type Storage } from './docHistory'

// A draft kept in the tab is offered only to the person who made it.

function tab(): Storage {
  const held = new Map<string, string>()
  return { getItem: (k) => held.get(k) ?? null, setItem: (k, v) => { held.set(k, v) }, removeItem: (k) => { held.delete(k) } }
}

describe('whose draft it is', () => {
  it('is offered to the person who made it and to nobody else', () => {
    const s = tab()
    saveDraft(s, draftKey(undefined), { v: 1, base: 0, doc: { t: 'mine' }, visibility: 'private', owner: 'u-1' })
    expect(loadDraft(s, draftKey(undefined), 0, 'u-1')?.doc).toEqual({ t: 'mine' })
    expect(loadDraft(s, draftKey(undefined), 0, 'u-2')).toBeNull()
    expect(loadDraft(s, draftKey(undefined), 0)).toBeNull()
  })

  it('travels with the hand-over from the view to the editor, and any version is asked with null', () => {
    const s = tab()
    handOverLiveDraft(s, 'd-1', 3, { t: 'saved' }, { t: 'live' }, 'private', undefined, 'u-1')
    expect(loadDraft(s, draftKey('d-1'), null, 'u-1')?.base).toBe(3)
    expect(loadDraft(s, draftKey('d-1'), null, 'u-2')).toBeNull()
  })

  it('the editor keeps and reads its draft with the signed-in person', () => {
    const page = readFileSync(join(__dirname, 'DashboardEditor.tsx'), 'utf8')
    expect(page).toContain('loadDraft<Dashboard>(tabStorage(), draftId, null, me.data?.id)')
    expect(page).toContain('else if (owner) setNotKept(!saveDraft(tabStorage(), draftId,')
  })
})
