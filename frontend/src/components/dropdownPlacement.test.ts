import { afterEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'

// The three refs of CustomDropdown (its box, its trigger, its list) are given a place on the screen here: the first
// three null refs a render makes. Nothing else in the component makes one.
const stage = vi.hoisted(() => ({
  made: 0,
  trigger: { top: 0, bottom: 40 },
  list: 260,
  // the scroll box the field sits in, as a parent of its box (null = only the screen)
  box: null as null | { top: number; bottom: number },
  options: [] as unknown[],
  focused: 0,
}))

vi.mock('react', async (importOriginal) => {
  const hooks = (await import('@/testing/fakeHooks')).fakeHooks
  return {
    ...(await importOriginal<typeof import('react')>()),
    ...hooks,
    useRef(init: unknown) {
      const ref = hooks.useRef(init) as { current: unknown }
      if (init === null && ref.current === null && stage.made < 3) {
        const at = stage.made++
        ref.current = at === 0
          // the field's box (what the list is fixed to); stage.trigger is its rect, and the trigger inside it sits elsewhere
          ? { querySelectorAll: () => stage.options, getBoundingClientRect: () => stage.trigger, parentElement: stage.box ? { parentElement: null, getBoundingClientRect: () => stage.box, scrollBox: true } : null }
          : at === 1 ? { getBoundingClientRect: () => ({ top: 700, bottom: 740 }) } : { get scrollHeight() { return stage.list } }
      }
      return ref
    },
  }
})
vi.mock('react-i18next', () => ({
  Trans: () => null,
  useTranslation: () => ({ t: (_key: string, fallback?: string) => fallback ?? _key }),
}))
vi.mock('@/hooks/useDismiss', () => ({ useDismiss: () => undefined }))

import CustomDropdown from './CustomDropdown'
import { placeList } from './dropdownPick'

const g = globalThis as unknown as Record<string, unknown>
g.window = { innerHeight: 800 }
g.getComputedStyle = (el: { scrollBox?: boolean }) => ({ overflowY: el.scrollBox ? 'auto' : 'visible' })

afterEach(() => {
  fakeUnmount()
  stage.made = 0
  stage.box = null
  stage.list = 260
  stage.options = []
  stage.focused = 0
})

type Props = Record<string, unknown>
const OPTIONS = [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }]
const draw = (extra: Props) => fakeRender(() => CustomDropdown({ options: OPTIONS, value: 'a', onChange: () => undefined, testId: 'dd', ...extra } as never))
const listOf = (tree: unknown) => elementsOf(tree, (p) => p.role === 'listbox')[0]?.props
const openList = (extra: Props) => {
  fakeUnmount()
  stage.made = 0
  const tree = draw(extra)
  ;(elementsOf(tree, (p) => p['data-testid'] === 'dd')[0].props.onClick as () => void)()
  return listOf(draw(extra))!
}

describe('placeList', () => {
  const screen = { top: 0, bottom: 800 }
  it('opens below when the room below holds the list', () => {
    expect(placeList({ top: 100, bottom: 140 }, screen, 260)).toEqual({ side: 'down', maxHeight: null })
  })
  it('turns up when the room below is short and the room above holds the list', () => {
    expect(placeList({ top: 600, bottom: 640 }, screen, 260)).toEqual({ side: 'up', maxHeight: null })
  })
  it('never turns up where the top would be cut: with neither side holding it the roomier side takes it, limited', () => {
    const r = placeList({ top: 150, bottom: 190 }, { top: 100, bottom: 300 }, 260)
    expect(r).toEqual({ side: 'down', maxHeight: 102 })
    const up = placeList({ top: 210, bottom: 250 }, { top: 100, bottom: 300 }, 260)
    expect(up).toEqual({ side: 'up', maxHeight: 102 })
  })
  it('asks no more than the list\'s own limit of 260', () => {
    expect(placeList({ top: 100, bottom: 140 }, { top: 0, bottom: 420 }, 900).side).toBe('down')
  })
  it('keeps a squeezed list at least 96 tall, scrolling inside', () => {
    expect(placeList({ top: 20, bottom: 60 }, { top: 0, bottom: 100 }, 260)).toEqual({ side: 'down', maxHeight: 96 })
  })
  it('takes a smaller least height for a list that must fit the room left', () => {
    expect(placeList({ top: 20, bottom: 60 }, { top: 0, bottom: 140 }, 260, 28)).toEqual({ side: 'down', maxHeight: 72 })
    expect(placeList({ top: 20, bottom: 60 }, { top: 0, bottom: 80 }, 260, 28)).toEqual({ side: 'down', maxHeight: 28 })
  })
})

describe('CustomDropdown placement', () => {
  it('opens below by default and above for "up"', () => {
    expect(String(openList({}).className)).toContain('top-full')
    expect(String(openList({ placement: 'up' }).className)).toContain('bottom-full')
  })

  it('"auto" near the bottom of the screen opens above, with no height limit when the list fits there', () => {
    stage.trigger = { top: 700, bottom: 740 }
    const list = openList({ placement: 'auto' })
    expect(String(list.className)).toContain('bottom-full')
    expect(list.style).toBeUndefined()
  })

  it('"auto" with room below opens below', () => {
    stage.trigger = { top: 100, bottom: 140 }
    expect(String(openList({ placement: 'auto' }).className)).toContain('top-full')
  })

  it('"auto" inside a window\'s scroll box reads the box, not the screen: short below in the box, it turns up', () => {
    stage.box = { top: 50, bottom: 400 }
    stage.trigger = { top: 330, bottom: 370 }
    expect(String(openList({ placement: 'auto' }).className)).toContain('bottom-full')
  })

  it('"auto" measures from the field\'s box (a label above the trigger is in it), not from the trigger', () => {
    // the box starts at 40 and the trigger reads 700: only the box's top says there is no room above and plenty below
    stage.trigger = { top: 40, bottom: 80 }
    expect(String(openList({ placement: 'auto', label: 'Hours' }).className)).toContain('top-full')
  })

  it('a list the room cut shorter shows its chosen option again at the new height; an uncut list does it once', () => {
    const chosen = { getAttribute: () => 'true', focus: () => { stage.focused++ }, offsetTop: 200, offsetHeight: 40 }
    stage.options = [chosen]
    stage.trigger = { top: 150, bottom: 190 }
    stage.box = { top: 100, bottom: 300 }
    openList({ placement: 'auto' })
    const cut = stage.focused
    stage.focused = 0
    stage.box = null
    stage.trigger = { top: 100, bottom: 140 }
    openList({ placement: 'auto' })
    expect(cut).toBeGreaterThan(stage.focused)
    expect(stage.focused).toBe(1)
  })

  it('"auto" with a scroll box too small for the list on both sides limits the list and keeps the top whole', () => {
    stage.box = { top: 100, bottom: 300 }
    stage.trigger = { top: 150, bottom: 190 }
    const list = openList({ placement: 'auto' })
    expect(String(list.className)).toContain('top-full')
    expect(list.style).toEqual({ maxHeight: 102 })
  })
})
