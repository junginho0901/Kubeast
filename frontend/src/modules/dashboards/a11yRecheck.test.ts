import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { menuHost } from '@/hooks/menuLayer'
import { isImeKey } from '@/utils/ime'
import { listShift } from './choiceDraft'
import { FRAME_WORDS } from './panels/flame/frameWords'

// What a saved picture keeps of the looks the drawings use, the Enter of an input method, where a list opens and
// where a menu is drawn, and the small things a screen reader and the keys get.

const css = (name: string) => name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)

describe('a saved PNG or PDF', () => {
  it('copies every style property the words on a frame are drawn with', () => {
    const png = readFileSync(join(__dirname, 'export/png.ts'), 'utf8')
    const copied = /const ALWAYS_COPIED = \[([^\]]*)\]/.exec(png)![1]
    const used = [...Object.keys(FRAME_WORDS.style), ...Object.keys(FRAME_WORDS).filter((k) => k !== 'style')].map(css)
    expect(used).toContain('paint-order')
    for (const p of used) expect(copied, p).toContain(`'${p}'`)
  })
})

describe('a key of an input method that is composing', () => {
  it('is told by either flag, or by the 229 Safari gives the Enter that ends it', () => {
    expect(isImeKey({ keyCode: 13, nativeEvent: { isComposing: true } })).toBe(true)
    expect(isImeKey({ isComposing: true })).toBe(true)
    expect(isImeKey({ keyCode: 229, nativeEvent: { isComposing: false } })).toBe(true)
    expect(isImeKey({ keyCode: 13, nativeEvent: { isComposing: false } })).toBe(false)
  })

  it('is asked for by every field that acts on Enter', () => {
    const files = ['VariablesBar.tsx', 'ChoicePicker.tsx', 'ai/ViewActionsBar.tsx', 'edit/transforms/TransformsSection.tsx', 'edit/SettingsEditor.tsx', '../../components/ui/TagInput.tsx', 'edit/SearchPicker.tsx', '../../components/goto/GoToWindow.tsx', 'panels/LogsPanel.tsx', 'profiles/ProfilesView.tsx', '../../components/search/SavedSearches.tsx']
    for (const f of files) expect(readFileSync(join(__dirname, f), 'utf8'), f).toContain('isImeKey(e)')
  })
})

describe('where a variable list opens', () => {
  it('stays at its button while it fits, and moves left by what would leave the window', () => {
    expect(listShift({ left: 20, right: 220 }, 0, 390)).toBe(0)
    expect(listShift({ left: 180, right: 480 }, 0, 390)).toBe(-98)
  })
  it('never past the left edge', () => {
    expect(listShift({ left: 20, right: 500 }, 0, 390)).toBe(-12)
  })
  it('reckons from where the button is when the list already moved', () => {
    expect(listShift({ left: 82, right: 382 }, -98, 390)).toBe(-98)
  })
})

describe('a menu opened inside a window', () => {
  afterEach(() => { vi.unstubAllGlobals() })
  it('is drawn inside that window, else on the page', () => {
    const body = {} as Element
    const dialog = {} as Element
    vi.stubGlobal('document', { body })
    const inside = { closest: (q: string) => (q.includes('[role="dialog"]') ? dialog : null) } as unknown as Element
    expect(menuHost(inside)).toBe(dialog)
    expect(menuHost({ closest: () => null } as unknown as Element)).toBe(body)
    expect(menuHost(null)).toBe(body)
  })
  it('by each of the menus that are portals', () => {
    for (const f of ['../../components/ui/Menu.tsx']) {
      expect(readFileSync(join(__dirname, f), 'utf8'), f).toContain('menuHost(')
    }
  })
})

describe('small things the keys and a screen reader get', () => {
  const src = (f: string) => readFileSync(join(__dirname, f), 'utf8')
  it('a pointer resting over a search list does not take the arrows back', () => {
    expect(src('edit/SearchPicker.tsx')).toContain('onMouseMove={() => setActive(i)}')
    expect(src('edit/SearchPicker.tsx')).not.toContain('onMouseEnter')
  })
  it('a variable says its name once when nothing else is chosen', () => {
    expect(src('edit/SearchPicker.tsx')).toContain('closed === ariaLabel ? ariaLabel')
  })
  it('an arrow with a modifier is left to the browser on the dashboard tabs', () => {
    // the editor's and the view's tabs are ui/Tabs, whose keys go through pressByArrow
    expect(src('edit/DashboardEditor.tsx')).toContain('<Tabs')
    expect(src('DashboardViewPage.tsx')).toMatch(/<Tabs\b[^>]*?\saria-label=\{t\('dashboards\.view\.tabs'\)\}/)
    expect(src('../../components/ui/arrowKeys.ts')).toContain('if (e.altKey || e.ctrlKey || e.metaKey) return')
  })
  it('each choice names what it chooses', () => {
    expect(src('RefreshControls.tsx')).toContain("ariaLabel={t('dashboards.view.autoRefresh')}")
    expect(src('TimeRangePicker.tsx')).toContain("ariaLabel={t('dashboards.view.zone')}")
    for (const key of ['matcher', 'grouping']) expect(src('edit/builder/PromQueryBuilder.tsx')).toContain(`ariaLabel={t('dashboards.builder.${key}')}`)
    expect(src('edit/builder/PromQueryBuilder.tsx')).toContain('className="w-20" ariaLabel={label}')
  })
  it('a list scrolled away from elsewhere closes only when its button moved', () => {
    expect(src('../../components/ui/anchored.ts')).toContain('if (scrollMovesButton(e.target, anchorRef?.current ?? from ?? null)) away()')
  })
  it('the colour pair of the frame words names the file they are in', () => {
    expect(src('../../../scripts/token-pairs.json')).toContain('panels/flame/frameWords.ts FRAME_WORDS')
  })
})
