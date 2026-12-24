import { describe, expect, it } from 'vitest'

import { canRedo, canUndo, clearDraft, commit, draftKey, handOverLiveDraft, loadDraft, MAX_UNDO, redo, saveDraft, startHistory, undo, type Storage } from './docHistory'

// The undo line is one stack for a person's edits and the AI help's, and the draft in the tab survives a reload.

const memory = (): Storage & { data: Map<string, string> } => {
  const data = new Map<string, string>()
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v), removeItem: (k) => void data.delete(k) }
}

describe('the undo line', () => {
  it('keeps the letters typed into one field as one step, and starts a new one after anything else', () => {
    let h = startHistory('a')
    h = commit(h, 'moved')
    for (const s of ['t', 'ti', 'tit']) h = commit(h, s, 'person', 'title')
    expect(h.past.length).toBe(2)
    expect(undo(h).present).toBe('moved')
    h = commit(h, 'f', 'person', 'folder')
    expect(undo(h).present).toBe('tit')
    h = commit(undo(h), 'f2', 'person', 'folder')
    expect(undo(h).present).toBe('tit')
  })

  it('takes back the newest change, whoever made it, and does it again', () => {
    let h = startHistory('a')
    h = commit(h, 'b', 'person')
    h = commit(h, 'c', 'ai')
    h = commit(h, 'd', 'person')
    expect(h.present).toBe('d')
    h = undo(h)
    expect(h.present).toBe('c')
    expect(h.lastBy).toBe('ai')
    h = undo(h)
    expect(h.present).toBe('b')
    h = redo(h)
    expect(h.present).toBe('c')
    h = redo(h)
    expect(h.present).toBe('d')
    expect(canRedo(h)).toBe(false)
    while (canUndo(h)) h = undo(h)
    expect(h.present).toBe('a')
  })

  it('drops what could be redone when a new change is made, and ignores a change that is the same value', () => {
    let h = commit(commit(startHistory(1), 2), 3)
    h = undo(h)
    expect(canRedo(h)).toBe(true)
    expect(commit(h, h.present)).toBe(h)
    h = commit(h, 9)
    expect(canRedo(h)).toBe(false)
    expect(undo(h).present).toBe(2)
  })

  it('keeps the newest MAX_UNDO steps', () => {
    let h = startHistory(0)
    for (let i = 1; i <= MAX_UNDO + 20; i++) h = commit(h, i)
    expect(h.past).toHaveLength(MAX_UNDO)
    while (canUndo(h)) h = undo(h)
    expect(h.present).toBe(20)
  })

  it('does nothing at either end', () => {
    const h = startHistory('x')
    expect(undo(h)).toBe(h)
    expect(redo(h)).toBe(h)
  })
})

describe('the draft in the tab', () => {
  const doc = { metadata: { title: 'T' } }

  it('gives back the draft saved on the same version and no other', () => {
    const s = memory()
    const key = draftKey('abc')
    saveDraft(s, key, { v: 1, base: 3, doc, visibility: 'shared' })
    expect(loadDraft(s, key, 3)?.doc).toEqual(doc)
    expect(loadDraft(s, key, 4)).toBeNull()
    expect(loadDraft(s, draftKey(undefined), 0)).toBeNull()
    clearDraft(s, key)
    expect(loadDraft(s, key, 3)).toBeNull()
  })

  it('keeps the id of the AI draft card a restored draft came from, and only a short text', () => {
    const s = memory()
    const key = draftKey('abc')
    saveDraft(s, key, { v: 1, base: 3, doc, visibility: 'shared', ai: 'card-1' })
    expect(loadDraft(s, key, 3)?.ai).toBe('card-1')
    saveDraft(s, key, { v: 1, base: 3, doc, visibility: 'shared', ai: 'x'.repeat(65) })
    expect(loadDraft(s, key, 3)?.ai).toBeUndefined()
    saveDraft(s, key, { v: 1, base: 3, doc, visibility: 'shared' })
    expect(loadDraft(s, key, 3)?.ai).toBeUndefined()
  })

  it('reads a broken or foreign value as no draft and survives a storage that throws', () => {
    const s = memory()
    s.data.set('k', '{not json')
    expect(loadDraft(s, 'k', 0)).toBeNull()
    s.data.set('k', JSON.stringify({ v: 2, base: 0, doc, visibility: 'private' }))
    expect(loadDraft(s, 'k', 0)).toBeNull()
    const broken: Storage = { getItem: () => { throw new Error('off') }, setItem: () => { throw new Error('full') }, removeItem: () => { throw new Error('off') } }
    expect(() => saveDraft(broken, 'k', { v: 1, base: 0, doc, visibility: 'private' })).not.toThrow()
    expect(loadDraft(broken, 'k', 0)).toBeNull()
    expect(() => clearDraft(broken, 'k')).not.toThrow()
    expect(loadDraft(undefined, 'k', 0)).toBeNull()
  })
})

describe('the view\'s live edit handed to the editor', () => {
  const saved = { spec: { panels: { a: 1 } } }
  const live = { spec: { panels: {} } }

  it('keeps the live document under the editor\'s key, so the editor opens on it (panels all deleted on the view)', () => {
    const s = memory()
    expect(handOverLiveDraft(s, 'd-1', 3, saved, live, 'private')).toBe(true)
    expect(loadDraft(s, draftKey('d-1'), 3)?.doc).toEqual(live)
    expect(loadDraft(s, draftKey('d-1'), 4)).toBeNull()
  })

  it('keeps nothing when the live document is the saved one, or there is no live edit or no storage', () => {
    const s = memory()
    expect(handOverLiveDraft(s, 'd-1', 3, saved, { ...saved }, 'private')).toBe(false)
    expect(handOverLiveDraft(s, 'd-1', 3, saved, null, 'private')).toBe(false)
    expect(s.data.size).toBe(0)
    expect(() => handOverLiveDraft(undefined, 'd-1', 3, saved, live, 'private')).not.toThrow()
  })
})
