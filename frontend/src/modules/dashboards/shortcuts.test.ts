import { describe, expect, it } from 'vitest'

import { SHORTCUTS, helpRows, keyOutcome, sequenceStep, shortcutOf, typingIn, type KeyInfo, type Shortcut } from './shortcuts'

const key = (k: string, mods: Partial<KeyInfo> = {}): KeyInfo => ({ key: k, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods })

describe('the keyboard shortcuts', () => {
  it('maps the view keys and the list keys', () => {
    expect(shortcutOf(key('r'), 'view', false)).toBe('refresh')
    expect(shortcutOf(key('e'), 'view', false)).toBe('edit')
    expect(shortcutOf(key('a'), 'view', false)).toBe('alarms')
    expect(shortcutOf(key('?', { shiftKey: true }), 'view', false)).toBe('help')
    expect(shortcutOf(key('/'), 'list', false)).toBe('search')
    expect(shortcutOf(key('n'), 'list', false)).toBe('create')
  })

  it('maps undo and redo in the editor, with Ctrl or Command, and no plain letter there', () => {
    expect(shortcutOf(key('z', { ctrlKey: true }), 'editor', false)).toBe('undo')
    expect(shortcutOf(key('z', { metaKey: true }), 'editor', false)).toBe('undo')
    expect(shortcutOf(key('Z', { ctrlKey: true, shiftKey: true }), 'editor', false)).toBe('redo')
    expect(shortcutOf(key('y', { ctrlKey: true }), 'editor', false)).toBe('redo')
    expect(shortcutOf(key('z'), 'editor', false)).toBeNull()
    expect(shortcutOf(key('r'), 'editor', false)).toBeNull()
  })

  it('is no shortcut while typing, with Alt, or with a modifier on a plain letter', () => {
    expect(shortcutOf(key('r'), 'view', true)).toBeNull()
    expect(shortcutOf(key('z', { ctrlKey: true }), 'editor', true)).toBeNull()
    expect(shortcutOf(key('r', { altKey: true }), 'view', false)).toBeNull()
    expect(shortcutOf(key('r', { ctrlKey: true }), 'view', false)).toBeNull()
    expect(shortcutOf(key('R', { shiftKey: true }), 'view', false)).toBeNull()
  })

  it('knows a typed-in target', () => {
    expect(typingIn({ tagName: 'input' })).toBe(true)
    expect(typingIn({ tagName: 'TEXTAREA' })).toBe(true)
    expect(typingIn({ tagName: 'DIV', isContentEditable: true })).toBe(true)
    expect(typingIn({ tagName: 'DIV', getAttribute: (n) => (n === 'role' ? 'combobox' : null) })).toBe(true)
    expect(typingIn({ tagName: 'BUTTON', getAttribute: () => null })).toBe(false)
    expect(typingIn(null)).toBe(false)
  })

  it('maps Explore keys: / goes to the query box, ? opens the help, not with a modifier', () => {
    expect(shortcutOf(key('/'), 'explore', false)).toBe('focusQuery')
    expect(shortcutOf(key('?', { shiftKey: true }), 'explore', false)).toBe('help')
    expect(shortcutOf(key('/', { ctrlKey: true }), 'explore', false)).toBeNull()
    expect(shortcutOf(key('r'), 'explore', false)).toBeNull()
    expect(shortcutOf(key('/'), 'explore', true)).toBeNull()
  })

  it('takes Ctrl or Command + S as save in the editor, also from a field, and nowhere else', () => {
    expect(shortcutOf(key('s', { ctrlKey: true }), 'editor', false)).toBe('save')
    expect(shortcutOf(key('s', { metaKey: true }), 'editor', true)).toBe('save')
    expect(shortcutOf(key('s', { ctrlKey: true, shiftKey: true }), 'editor', false)).toBeNull()
    expect(shortcutOf(key('s', { ctrlKey: true }), 'view', false)).toBeNull()
    expect(shortcutOf(key('s'), 'editor', false)).toBeNull()
  })

  it('runs g then d or e as a sequence, dropped by any other key, a modifier or a field', () => {
    const a = sequenceStep(null, key('g'), false)
    expect(a).toEqual({ armed: 'g', which: null })
    expect(sequenceStep('g', key('d'), false)).toEqual({ armed: null, which: 'goDashboards' })
    expect(sequenceStep('g', key('e'), false)).toEqual({ armed: null, which: 'goExplore' })
    expect(sequenceStep('g', key('x'), false)).toEqual({ armed: null, which: null })
    expect(sequenceStep('g', key('d', { ctrlKey: true }), false).which).toBeNull()
    expect(sequenceStep(null, key('g'), true).armed).toBeNull()
    expect(sequenceStep('g', key('g'), false).armed).toBe('g')
  })

  it('reads the time, dashboard, panel and alerts chords, each only where the screen has a handler', () => {
    const all = () => true
    expect(sequenceStep(null, key('t'), false, all).armed).toBe('t')
    expect(sequenceStep('t', key('ArrowLeft'), false, all).which).toBe('shiftBack')
    expect(sequenceStep('t', key('ArrowRight'), false, all).which).toBe('shiftForward')
    expect(sequenceStep('t', key('z'), false, all).which).toBe('zoomOut')
    expect(sequenceStep('d', key('r'), false, all).which).toBe('refresh')
    expect(sequenceStep('d', key('l'), false, all).which).toBe('legends')
    expect(sequenceStep('p', key('e'), false, all).which).toBe('editPanel')
    // Grafana's panel-overview page: `v` opens the panel large, `p v` pastes a panel
    expect(sequenceStep('p', key('v'), false, all).which).toBe('pastePanel')
    expect(sequenceStep('p', key('i'), false, all).which).toBe('inspect')
    expect(sequenceStep('p', key('i'), false, (s) => s === 'pastePanel').which).toBeNull()
    expect(sequenceStep('p', key('x'), false, all).which).toBe('explorePanel')
    expect(sequenceStep('p', key('s'), false, all).which).toBe('sharePanel')
    expect(sequenceStep('p', key('c'), false, all).which).toBe('copyPanel')
    expect(sequenceStep('p', key('l'), false, all).which).toBe('legendPanel')
    expect(sequenceStep('d', key('k'), false, all).which).toBe('kiosk')
    // typed into a field, none of them starts or finishes
    expect(sequenceStep('p', key('x'), true, all).which).toBeNull()
    expect(sequenceStep('d', key('k'), true, all)).toEqual({ armed: null, which: null })
    expect(sequenceStep('g', key('a'), false, all).which).toBe('goAlerts')
    // "g" then "d" is the list, not the "d" prefix
    expect(sequenceStep('g', key('d'), false, all)).toEqual({ armed: null, which: 'goDashboards' })
    // a screen with no handler for any key of a prefix leaves the key alone
    const listOnly = (s: Shortcut) => s === 'goExplore' || s === 'goDashboards'
    expect(sequenceStep(null, key('t'), false, listOnly).armed).toBeNull()
    expect(sequenceStep(null, key('p'), false, listOnly).armed).toBeNull()
    expect(sequenceStep('t', key('z'), false, (s) => s === 'shiftBack').which).toBeNull()
    expect(sequenceStep('t', key('z', { shiftKey: true }), false, all).which).toBeNull()
  })

  it('leaves Ctrl+K and Command+K to the console Go to window on every screen, from a field too; F alone is the jump', () => {
    for (const scope of ['view', 'list', 'editor', 'explore', 'global'] as const) {
      for (const typing of [false, true]) {
        expect(shortcutOf(key('k', { ctrlKey: true }), scope, typing)).toBeNull()
        expect(shortcutOf(key('k', { metaKey: true }), scope, typing, true)).toBeNull()
      }
    }
    expect(keyOutcome(null, key('k', { ctrlKey: true }), 'view', false, () => true).which).toBeNull()
    expect(shortcutOf(key('f'), 'view', false)).toBe('jump')
  })

  it('lists Ctrl+K in the help once, as the layout\'s Go to window, and F as the dashboards jump', () => {
    expect(SHORTCUTS.filter((s) => s.id === 'goTo')).toEqual([{ id: 'goTo', scope: 'global', keys: 'Ctrl+K' }])
    expect(SHORTCUTS.find((s) => s.id === 'jump')?.keys).toBe('F')
  })

  it('reads e after a waiting g as Explore on the view, for a writer and a reader alike, and a one-key shortcut clears the wait', () => {
    // the screen runs handlers[which]: a writer has edit, a reader has none; both have the go keys
    const writer: Partial<Record<string, true>> = { edit: true, goExplore: true, goDashboards: true, refresh: true }
    const reader: Partial<Record<string, true>> = { goExplore: true, goDashboards: true, refresh: true }
    for (const handlers of [writer, reader]) {
      const has = (s: Shortcut) => !!handlers[s]
      const first = keyOutcome(null, key('g'), 'view', false, has)
      expect(first).toEqual({ armed: 'g', which: null })
      const second = keyOutcome(first.armed, key('e'), 'view', false, has)
      expect(second.which).toBe('goExplore')
      expect(handlers[second.which as string]).toBe(true)
    }
    const every = () => true
    expect(keyOutcome(null, key('e'), 'view', false, every).which).toBe('edit')
    const afterR = keyOutcome('g', key('r'), 'view', false, every)
    expect(afterR).toEqual({ armed: null, which: 'refresh' })
    expect(keyOutcome(afterR.armed, key('x'), 'view', false, every).which).toBeNull()
    expect(keyOutcome('g', key('e'), 'view', false, () => false).which).toBe('edit')
    // after "p", "e" is the panel's editor, not the dashboard's
    expect(keyOutcome('p', key('e'), 'view', false, every).which).toBe('editPanel')
    expect(keyOutcome('p', key('e'), 'view', false, (s) => s === 'edit').which).toBe('edit')
  })

  it('leaves the switched-off shortcuts out of the help', () => {
    const ids = (off: Shortcut[]) => helpRows(['view', 'global'], off).map((r) => r.id)
    expect(ids([])).toEqual(expect.arrayContaining(['goDashboards', 'goExplore', 'refresh']))
    expect(ids(['goDashboards', 'goExplore'])).not.toContain('goExplore')
    expect(ids(['goDashboards', 'goExplore'])).not.toContain('goDashboards')
    expect(ids(['goDashboards', 'goExplore'])).toContain('refresh')
  })

  it('counts the Monaco editor as typing', () => {
    expect(typingIn({ tagName: 'DIV', closest: (s) => (s === '.monaco-editor' ? {} : null) })).toBe(true)
    expect(typingIn({ tagName: 'DIV', closest: () => null })).toBe(false)
  })

  it('lists every shortcut once for the help', () => {
    const ids = SHORTCUTS.map((s) => s.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const s of SHORTCUTS) expect(s.keys).not.toBe('')
  })
})
