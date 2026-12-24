import { afterEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount, textsOf } from '@/testing/fakeHooks'

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o ? `${key} ${JSON.stringify(o)}` : key) }) }))

import { SuggestList, SuggestOption } from '@/components/ui/SuggestList'
import { Textarea } from '@/components/ui/TextField'
import QueryBox from './QueryBox'
import { boxKey } from './keys'
import type { CompletionContext, Suggestion } from './completion'
import type { CompletionSource, SuggestAnswer } from './source'

// The query box by the keyboard: what each key does with the list closed and open, the list as a screen reader is
// told of it, and a pick written into the query.

afterEach(() => fakeUnmount())

describe('the keys of the query box', () => {
  const closed = { open: false, active: 0, count: 0 }
  const open = { open: true, active: 1, count: 3 }
  const act = (state: typeof closed, key: string, mods: Record<string, unknown> = {}) => {
    const out = boxKey(state, { key, ...mods })
    return [out.action, out.active, out.prevent, out.stop]
  }

  it('runs on Enter and on Ctrl or Cmd+Enter, and leaves Shift+Enter its new line', () => {
    expect(act(closed, 'Enter')).toEqual(['run', 0, true, false])
    expect(act(open, 'Enter', { metaKey: true })).toEqual(['run', 1, true, false])
    expect(act(closed, 'Enter', { ctrlKey: true })).toEqual(['run', 0, true, false])
    expect(act(closed, 'Enter', { shiftKey: true })).toEqual(['none', 0, false, false])
  })

  it('moves through the list with the arrows, around its ends, takes one with Enter or Tab and closes it with Escape alone', () => {
    expect(act(open, 'ArrowDown')).toEqual(['move', 2, true, false])
    expect(act({ ...open, active: 2 }, 'ArrowDown')).toEqual(['move', 0, true, false])
    expect(act({ ...open, active: 0 }, 'ArrowUp')).toEqual(['move', 2, true, false])
    expect(act(open, 'Enter')).toEqual(['accept', 1, true, false])
    expect(act(open, 'Tab')).toEqual(['accept', 1, true, false])
    expect(act(open, 'Tab', { shiftKey: true })).toEqual(['none', 1, false, false])
    expect(act(open, 'Escape')).toEqual(['close', 1, true, true])
  })

  it('leaves the arrows, Tab and Escape to the page while the list is closed, and opens it on Alt+Down or Ctrl+Space', () => {
    for (const key of ['ArrowDown', 'ArrowUp', 'Tab', 'Escape', 'Home', 'End']) expect(act(closed, key)).toEqual(['none', 0, false, false])
    expect(act(closed, 'ArrowDown', { altKey: true })).toEqual(['open', 0, true, false])
    expect(act(closed, ' ', { ctrlKey: true })).toEqual(['open', 0, true, false])
  })

  it('takes nothing while an input method composes, Safari\'s ending Enter too', () => {
    expect(act(open, 'Enter', { isComposing: true })).toEqual(['none', 1, false, false])
    expect(act(closed, 'Enter', { keyCode: 229 })).toEqual(['none', 0, false, false])
    expect(act(open, 'Process')).toEqual(['none', 1, false, false])
  })
})

describe('the query box', () => {
  const metric = (label: string): Suggestion => ({ kind: 'metric', label, insert: label })
  const answers: Record<string, SuggestAnswer> = {
    metric: { items: [metric('rate'), metric('rate_limit_hits'), metric('irate')] },
    labelName: { items: [{ kind: 'label', label: 'job', insert: 'job' }] },
    labelValue: { items: [{ kind: 'value', label: 'api', insert: 'api' }] },
  }
  const asked: CompletionContext[] = []
  const source: CompletionSource = {
    suggest: async (ctx) => {
      asked.push(ctx)
      return answers[ctx.kind] ?? { items: [] }
    },
  }
  let value = ''
  let runs = 0
  const draw = () => fakeRender(() => QueryBox({
    store: 'prometheus', value, onChange: (v) => { value = v }, onRun: () => { runs += 1 }, source,
    label: 'Query', placeholder: 'PromQL', hint: 'the keys', debounceMs: 0,
  }))
  const area = () => elementsOf(draw(), (_p, type) => type === Textarea)[0].props
  const list = () => elementsOf(draw(), (_p, type) => type === SuggestList)[0].props
  const options = () => elementsOf(draw(), (_p, type) => type === SuggestOption).map((o) => o.props)
  // typed a key at a time, as a person types: each change is one letter more at the end
  const type = (text: string) => {
    for (let i = value.length + 1; i <= text.length; i++) {
      const now = text.slice(0, i)
      ;(area().onChange as (e: unknown) => void)({ target: { value: now, selectionStart: now.length } })
    }
  }
  const press = (key: string, mods: Record<string, unknown> = {}) => {
    const e = {
      key, keyCode: 0, nativeEvent: { isComposing: false }, prevented: false, stopped: false,
      preventDefault() { this.prevented = true },
      stopPropagation() { this.stopped = true },
      ...mods,
    }
    ;(area().onKeyDown as (e: unknown) => void)(e)
    return e
  }
  const settle = async () => {
    draw()
    await new Promise((r) => setTimeout(r, 5))
  }

  it('names its list and its keys to a screen reader, the list hidden until it has suggestions', () => {
    value = ''
    const props = area()
    expect([props['aria-autocomplete'], props['aria-haspopup'], props['aria-activedescendant'], props['aria-label']]).toEqual(['list', 'listbox', undefined, 'Query'])
    expect(props['aria-controls']).toBe(list().id)
    expect(list().listed).toBe(false)
    const hint = elementsOf(draw(), (p) => p.id === props['aria-describedby'])[0]
    expect(textsOf(hint)).toEqual(['the keys'])
  })

  it('opens the list after a word begun, moves through it and takes the active one with Enter', async () => {
    value = ''
    type('ra')
    await settle()
    expect(list().listed).toBe(true)
    expect(options().map((o) => [o.id, o.active])).toEqual([[`${list().id}-o0`, true], [`${list().id}-o1`, false], [`${list().id}-o2`, false]])
    expect(area()['aria-activedescendant']).toBe(`${list().id}-o0`)
    expect(textsOf(elementsOf(draw(), (p) => p['data-testid'] === 'explore-suggestions-said')[0])).toEqual(['dashboards.explore.suggestionsCount {"count":3}'])
    expect(press('ArrowDown').prevented).toBe(true)
    expect(area()['aria-activedescendant']).toBe(`${list().id}-o1`)
    press('Enter')
    expect(value).toBe('rate_limit_hits')
    expect(list().listed).toBe(false)
    expect(runs).toBe(0)
  })

  it('opens no list for an answer that comes after the box lost the focus', async () => {
    value = ''
    type('ra')
    ;(area().onBlur as () => void)()
    await settle()
    expect(list().listed).toBe(false)
    type('rat')
    await settle()
    expect(list().listed).toBe(true)
  })

  it('closes the list with Escape, which goes no further, then runs on Enter', async () => {
    value = ''
    type('ra')
    await settle()
    const esc = press('Escape')
    expect([esc.prevented, esc.stopped, !list().listed]).toEqual([true, true, true])
    press('Enter')
    expect(runs).toBe(1)
    expect(press('Enter', { shiftKey: true }).prevented).toBe(false)
    expect(press('Enter', { nativeEvent: { isComposing: true } }).prevented).toBe(false)
    expect(runs).toBe(1)
  })

  it('goes from a label name taken to its values', async () => {
    value = ''
    asked.length = 0
    type('up{')
    await settle()
    expect(options().map((o) => o['data-kind'])).toEqual(['label'])
    press('Tab')
    expect(value).toBe('up{job=""')
    await settle()
    expect(asked.map((c) => [c.kind, c.label ?? '', c.metric ?? ''])).toEqual([['labelName', '', 'up'], ['labelValue', 'job', 'up']])
    expect(options().map((o) => o['data-kind'])).toEqual(['value'])
  })

  it('opens on Ctrl+Space where nothing is written, and says why the names could not be read', async () => {
    value = ''
    asked.length = 0
    const failing: CompletionSource = { suggest: async (ctx) => { asked.push(ctx); return { items: [], failed: 'Prometheus did not answer' } } }
    const box = () => fakeRender(() => QueryBox({ store: 'prometheus', value, onChange: (v) => { value = v }, onRun: () => {}, source: failing, label: 'Query', placeholder: '', hint: '', debounceMs: 0 }))
    const e = { key: ' ', ctrlKey: true, keyCode: 32, nativeEvent: { isComposing: false }, preventDefault() {}, stopPropagation() {} }
    ;(elementsOf(box(), (_p, t) => t === Textarea)[0].props.onKeyDown as (e: unknown) => void)(e)
    box()
    await new Promise((r) => setTimeout(r, 5))
    const tree = box()
    expect(asked.map((c) => [c.kind, c.prefix])).toEqual([['metric', '']])
    expect(textsOf(elementsOf(tree, (p) => p['data-testid'] === 'explore-suggestions-failed')[0])).toEqual(['dashboards.explore.suggestionsFailed {"reason":"Prometheus did not answer"}'])
  })
})
