import { readFileSync } from 'node:fs'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'

vi.mock('react', async (importOriginal) => {
  const real = await importOriginal<typeof import('react')>()
  const { fakeHooks } = await import('@/testing/fakeHooks')
  // static markup needs React's own hooks; a part called directly runs on the fake ones
  const pick = <K extends keyof typeof fakeHooks>(name: K) => (...a: unknown[]) => {
    const own = (real as unknown as Record<string, (...x: unknown[]) => unknown>)[name]
    return ((globalThis as { fake?: boolean }).fake ? (fakeHooks[name] as unknown as (...x: unknown[]) => unknown) : own)(...a)
  }
  return { ...real, ...Object.fromEntries((Object.keys(fakeHooks) as (keyof typeof fakeHooks)[]).map((k) => [k, pick(k)])) }
})
vi.mock('react-i18next', () => ({
  Trans: () => null,
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'ko' } }),
}))
vi.mock('@/hooks/useDismiss', () => ({ useDismiss: () => undefined }))

import { addMonths, dayOf, dayText, monthWeeks, moveDay, pickRange, timeOf } from './calendar'
import { ActionCard } from './ActionCard'
import { Checkbox } from './Checkbox'
import { Chip } from './Chip'
import { DatePicker } from './DatePicker'
import { DateTextInput } from './DateTextInput'
import { Field, Fieldset } from './Field'
import { FieldButton } from './FieldButton'
import FilePicker from './FilePicker'
import { addTags, minuteChoices, stepped } from './inputText'
import { QuantityPicker } from './QuantityPicker'
import { RadioGroup } from './RadioGroup'
import { SearchInput } from './SearchInput'
import Select from './Select'
import { SelectBox } from './SelectBox'
import SuggestInput from './SuggestInput'
import { TagInput } from './TagInput'
import { Textarea, TextField } from './TextField'
import { TimePicker } from './TimePicker'

const html = (type: unknown, props: object) => renderToStaticMarkup(h(type as never, props as never))
type Props = Record<string, any>
function called(run: () => unknown) {
  ;(globalThis as { fake?: boolean }).fake = true
  return fakeRender(run)
}
const find = (tree: unknown, match: (p: Props, type: unknown) => boolean) => elementsOf(tree, match as never).map((e) => e.props as Props)
const key = (k: string, target: object = {}) => ({ key: k, preventDefault: vi.fn(), stopPropagation: vi.fn(), target, nativeEvent: {} })

afterEach(() => { fakeUnmount(); (globalThis as { fake?: boolean }).fake = false })

describe('Field and Fieldset', () => {
  const control = (ids: object) => h('input', ids)

  it('ties the label, and the help to the control', () => {
    const out = html(Field, { label: 'Name', hint: 'Short', required: true, children: control, count: { value: 2, max: 10 } })
    const id = /<label for="([^"]+)"/.exec(out)![1]
    expect(out).toContain(`id="${id}" aria-describedby="${id}-hint" aria-required="true"`)
    expect(out).toContain('2/10')
  })

  it('keeps the help over the error, names both, and says the control is wrong', () => {
    const out = html(Field, { label: 'Name', hint: 'Short', problem: 'Taken', children: control })
    expect(out).toContain('aria-invalid="true"')
    expect(out).toMatch(/aria-describedby="[^"]+-hint [^"]+-problem"/)
    expect(out.indexOf('Short')).toBeGreaterThan(-1)
    expect(out.indexOf('Short')).toBeLessThan(out.indexOf('Taken'))
  })

  it('describes the group of a fieldset', () => {
    const out = html(Fieldset, { label: 'Kinds', problem: 'Pick one', optional: true, children: 'x' })
    expect(out).toMatch(/<fieldset aria-describedby="[^"]+-problem"/)
    expect(out).toContain('ui.optional')
  })
})

describe('text boxes', () => {
  it('TextField is a plain .field without affixes, and a box with them', () => {
    expect(html(TextField, { 'aria-label': 'a', invalid: true })).toMatch(/^<input [^>]*aria-invalid="true"[^>]*class="field h-10 /)
    const boxed = html(TextField, { 'aria-label': 'a', value: 'x', onChange: () => {}, prefix: 'https://', onClear: () => {}, size: 'small' })
    expect(boxed).toContain('field field-box h-9')
    expect(boxed).toContain('aria-label="ui.clear"')
  })

  it('clears, only while there is a value', () => {
    const onClear = vi.fn()
    const tree = called(() => TextField({ value: 'x', onChange: () => {}, onClear }))
    find(tree, (p) => p['aria-label'] === 'ui.clear')[0].onClick()
    expect(onClear).toHaveBeenCalled()
    expect(html(TextField, { value: '', onChange: () => {}, onClear })).not.toContain('ui.clear')
  })

  it('Textarea says it is wrong', () => {
    expect(html(Textarea, { invalid: true })).toContain('aria-invalid="true"')
  })

  it('SearchInput clears to the empty text', () => {
    const onValueChange = vi.fn()
    const tree = called(() => SearchInput({ value: 'abc', onValueChange, 'aria-label': 'Find' }))
    find(tree, (p) => p['aria-label'] === 'ui.clear')[0].onClick()
    expect(onValueChange).toHaveBeenCalledWith('')
    expect(html(SearchInput, { value: '', onValueChange, 'aria-label': 'Find' })).not.toContain('<button')
  })
})

describe('boxes, radios and choices', () => {
  it('Checkbox wraps its words in the label and reports the new state', () => {
    const onCheckedChange = vi.fn()
    expect(html(Checkbox, { checked: true, label: 'All' })).toMatch(/^<label class="check-label[^>]*><input type="checkbox"/)
    const tree = called(() => Checkbox({ checked: false, onCheckedChange }))
    find(tree, (p) => p.type === 'checkbox')[0].onChange({ target: { checked: true } })
    expect(onCheckedChange).toHaveBeenCalledWith(true)
  })

  it('RadioGroup is one named group of radios', () => {
    const out = html(RadioGroup, { value: 'b', onValueChange: () => {}, 'aria-label': 'Mode', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B', description: 'd' }] })
    expect(out).toContain('role="radiogroup"')
    expect(out.match(/name="([^"]+)"/g)![0]).toBe(out.match(/name="([^"]+)"/g)![1])
    expect(out).toMatch(/aria-describedby="[^"]+-1"/)
  })

  it('SelectBox is a pressed button, or the label of a radio', () => {
    expect(html(SelectBox, { selected: true, onSelect: () => {}, title: 'A' })).toContain('aria-pressed="true"')
    expect(html(SelectBox, { selected: true, onSelect: () => {}, title: 'A', control: 'radio' })).toMatch(/<label class="choice-card[^>]*data-chosen="true"/)
  })

  it('Select heads each group once, clears, and does not open when read only', () => {
    const onChange = vi.fn()
    const options = [{ value: 'a', label: 'A', group: 'One' }, { value: 'b', label: 'B', group: 'One' }, { value: 'c', label: 'C', group: 'Two' }]
    const draw = (extra: object = {}) => called(() => Select({ options, value: 'a', onChange, clearable: true, testId: 's', ...extra }))
    find(draw(), (p) => p['aria-label'] === 'ui.clear')[0].onClick()
    expect(onChange).toHaveBeenCalledWith('')
    find(draw(), (p) => p['data-testid'] === 's')[0].onClick()
    expect(find(draw(), (p) => p.role === 'presentation').map((p) => p.children)).toEqual(['One', 'Two'])
    fakeUnmount()
    find(draw({ readOnly: true }), (p) => p['data-testid'] === 's')[0].onClick()
    expect(find(draw({ readOnly: true }), (p) => p.role === 'listbox')).toHaveLength(0)
  })

  it('FieldButton says whether it is open and clears beside itself', () => {
    const out = html(FieldButton, { value: 'x', open: true, onClear: () => {} })
    expect(out).toContain('aria-expanded="true"')
    expect(out).toContain('aria-label="ui.clear"')
    expect(html(FieldButton, { placeholder: 'Pick' })).toContain('text-fg-placeholder')
  })

  it('SuggestInput is a combobox, FilePicker has the words of its kind', () => {
    const combo = html(SuggestInput, { value: '', onChange: () => {}, suggestions: [] })
    expect(combo).toContain('role="combobox"')
    expect(combo).toContain('class="field h-10 ')
    expect(html(SuggestInput, { value: '', onChange: () => {}, suggestions: [], size: 'small', mono: true, className: 'w-28' })).toContain('class="field h-9 px-3 text-sm font-mono w-28"')
    expect(html(FilePicker, { kind: 'kubeconfig', variant: 'button' })).toContain('ui.chooseKubeconfig')
    expect(html(FilePicker, { kind: 'csv' })).toContain('ui.chooseCsv')
    expect(html(FilePicker, { kind: 'csv', inputTestId: 'f' })).toContain('<input type="file" class="hidden" accept=".csv" data-testid="f"/>')
  })
})

describe('an icon picker, a card to press and read-only chips', () => {
  it('FilePicker as an icon has no box, and keeps its hidden input', () => {
    const out = html(FilePicker, { variant: 'icon', label: 'Attach', testId: 'a', inputTestId: 'i', onFiles: () => {} })
    expect(out).toMatch(/^<button[^>]*aria-label="Attach"/)
    expect(out).toContain('data-testid="i"')
    expect(out).not.toContain('<div')
  })

  it('ActionCard holds no state', () => {
    expect(html(ActionCard, { children: 'x' })).toBe('<button type="button" class="choice-card ">x</button>')
  })

  it('Chip can be a list item that is only read, or removed by a named button', () => {
    expect(html(Chip, { as: 'li', children: 'a' })).toBe('<li data-static="true" class="chip"><span class="chip-label">a</span></li>')
    expect(html(Chip, { as: 'li', tone: 'critical', onRemove: () => {}, removeLabel: 'Remove a', removeTestId: 'r', children: 'a' })).toContain('<li data-tone="critical" class="chip"><span class="chip-label">a</span><button type="button" aria-label="Remove a" data-testid="r"')
  })
})

describe('number and tags', () => {
  it('steps inside the limits', () => {
    expect(stepped('3', 1, 0, 3)).toBe('3')
    expect(stepped('3', -1, 0)).toBe('2')
    expect(stepped('abc', 1, 0)).toBe('0')
  })

  it('QuantityPicker moves by its buttons and arrow keys, and takes typing', () => {
    const onChange = vi.fn()
    const tree = called(() => QuantityPicker({ value: '2', onChange, max: 5, 'aria-label': 'Replicas' }))
    find(tree, (p) => p['aria-label'] === 'ui.increase')[0].onClick()
    const input = find(tree, (p) => p.inputMode === 'numeric')[0]
    input.onKeyDown(key('ArrowDown'))
    input.onChange({ target: { value: '40' } })
    expect(onChange.mock.calls.map((c) => c[0])).toEqual(['3', '1', '40'])
  })

  it('adds tags once each, up to the limit', () => {
    expect(addTags(['a'], ' b, a ,c', 3)).toEqual(['a', 'b', 'c'])
    expect(addTags(['a'], 'b', 1)).toEqual(['a'])
  })

  it('TagInput adds on Enter and takes the last away with Backspace', () => {
    const onChange = vi.fn()
    const draw = () => called(() => TagInput({ values: ['a'], onChange, 'aria-label': 'Tags' }))
    const input = () => find(draw(), (p) => p['aria-label'] === 'Tags')[0]
    input().onKeyDown(key('Backspace'))
    input().onChange({ target: { value: 'b' } })
    input().onKeyDown(key('Enter'))
    expect(onChange.mock.calls.map((c) => c[0])).toEqual([[], ['a', 'b']])
  })

  it('TagInput adds on a comma, and waits while the word is still being composed', () => {
    const onChange = vi.fn()
    const draw = () => called(() => TagInput({ values: ['a'], onChange, 'aria-label': 'Tags' }))
    const input = () => find(draw(), (p) => p['aria-label'] === 'Tags')[0]
    input().onChange({ target: { value: 'ㅎ' } })
    input().onKeyDown({ ...key('Enter'), nativeEvent: { isComposing: true } })
    input().onKeyDown({ ...key('Enter'), keyCode: 229 })
    expect(onChange).not.toHaveBeenCalled()
    input().onChange({ target: { value: 'c' } })
    input().onKeyDown(key(','))
    expect(onChange).toHaveBeenLastCalledWith(['a', 'c'])
  })
})

describe('dates and times', () => {
  const day = (text: string) => dayOf(text)!

  it('lays out a month from the week start', () => {
    const weeks = monthWeeks(day('2026-12-01'))
    expect(weeks[0].map((d) => d?.getDate() ?? null)).toEqual([null, null, 1, 2, 3, 4, 5])
    expect(monthWeeks(day('2026-12-01'), 1)[0][1]!.getDate()).toBe(1)
  })

  it('moves by the keys of the grid, keeping to the month\'s end', () => {
    expect(dayText(moveDay('ArrowDown', day('2026-12-28'), false)!)).toBe('2027-01-04')
    expect(dayText(moveDay('Home', day('2026-12-24'), false)!)).toBe('2026-12-20')
    expect(dayText(moveDay('PageDown', day('2027-01-31'), false)!)).toBe('2027-02-28')
    expect(dayText(addMonths(day('2024-02-29'), 12))).toBe('2025-02-28')
    expect(moveDay('a', day('2026-12-24'), false)).toBeNull()
    expect(timeOf('2026-12-24 10:30')).toBe('10:30')
  })

  it('gives an end field the end of the picked day, and keeps a typed time', () => {
    const picked = (value: string, edge: 'start' | 'end') => {
      const onPick = vi.fn()
      const draw = () => called(() => DatePicker({ value, edge, onPick, testId: 'd' }))
      find(draw(), (p) => p['data-testid'] === 'd')[0].onClick()
      find(draw(), (p) => p['data-day'] === '2026-12-20')[0].onClick()
      fakeUnmount()
      return onPick.mock.calls[0][0]
    }
    expect(picked('2026-12-01', 'end')).toBe('2026-12-20 23:59')
    expect(picked('2026-12-01', 'start')).toBe('2026-12-20 00:00')
    expect(picked('2026-12-01 10:30', 'end')).toBe('2026-12-20 10:30')
  })

  it('picks a range with two presses', () => {
    expect(pickRange('', '', '2026-12-10')).toEqual(['2026-12-10', ''])
    expect(pickRange('2026-12-10', '', '2026-12-20')).toEqual(['2026-12-10', '2026-12-20'])
    expect(pickRange('2026-12-10', '', '2026-12-01')).toEqual(['2026-12-01', ''])
    expect(pickRange('2026-12-10', '2026-12-20', '2026-12-25')).toEqual(['2026-12-25', ''])
  })

  it('DatePicker opens a calendar with Korean weekdays, and picks a range over two months', () => {
    const onRangeChange = vi.fn()
    let range: [string, string] = ['2026-12-10', '']
    const draw = () => called(() => DatePicker({ mode: 'range', start: range[0], end: range[1], onRangeChange: (a, b) => { range = [a, b]; onRangeChange(a, b) }, testId: 'd' }))
    const trigger = () => find(draw(), (p) => p['data-testid'] === 'd')[0]
    expect(trigger()['aria-expanded']).toBe(false)
    trigger().onClick()
    expect(find(draw(), (p) => p.role === 'grid')).toHaveLength(2)
    expect(find(draw(), (p) => p.role === 'columnheader')[0].children).toBe('일')
    find(draw(), (p) => p['data-day'] === '2026-12-20')[0].onClick()
    expect(onRangeChange).toHaveBeenCalledWith('2026-12-10', '2026-12-20')
    expect(trigger()['aria-expanded']).toBe(false)
  })

  it('moves the one tab stop with the arrow keys', () => {
    const draw = () => called(() => DatePicker({ value: '2026-12-31', onPick: () => {}, testId: 'd' }))
    find(draw(), (p) => p['data-testid'] === 'd')[0].onClick()
    find(draw(), (p) => p.role === 'dialog')[0].onKeyDown(key('ArrowRight', { dataset: { day: '2026-12-31' } }))
    expect(find(draw(), (p) => p.tabIndex === 0 && p['data-day']).map((p) => p['data-day'])).toEqual(['2027-01-01'])
  })

  it('TimePicker lists the hours and minutes and keeps an odd minute', () => {
    expect(minuteChoices(15, '07')).toEqual(['00', '07', '15', '30', '45'])
    const onChange = vi.fn()
    const draw = () => called(() => TimePicker({ value: '10:30', onChange, testId: 't' }))
    find(draw(), (p) => p['data-testid'] === 't')[0].onClick()
    expect(find(draw(), (p) => p.role === 'listbox').map((p) => p['aria-label'])).toEqual(['ui.hours', 'ui.minutes'])
    const options = find(draw(), (p, type) => type === 'button' && p.role === 'option')
    options.find((p) => p.children === '11')!.onClick()
    expect(onChange).toHaveBeenCalledWith('11:30')
  })

  it('DateTextInput keeps the typed box and adds the pickers', () => {
    const out = html(DateTextInput, { value: '2026-02-31', onChange: () => {}, withTime: true, testId: 'x' })
    expect(out).toContain('placeholder="YYYY-MM-DD HH:mm"')
    expect(out).toContain('aria-invalid="true"')
    expect(out).toContain('data-testid="x-calendar"')
    expect(out).toContain('data-testid="x-clock"')
  })
})

describe('the search box', () => {
  it('keeps its mark and its clear button beside the words, never over them', () => {
    const drawn = html(SearchInput, { value: 'abc', onValueChange: () => {}, 'aria-label': 'Find' })
    // the padding is the box's; the input brings none that could lose to it or to the mark
    expect(drawn).toMatch(/^<span class="field field-box search-field [^"]*"/)
    expect(drawn).toMatch(/<input [^>]*class="field-input"/)
    const css = readFileSync(new URL('../../ui-components.css', import.meta.url), 'utf8')
    for (const rule of css.match(/\.search-field[^{}]*\{[^}]*\}/g) ?? []) expect(rule).not.toMatch(/\babsolute\b|\bpl-/)
    expect(css).toMatch(/\.field-input \{\s*@apply [^;]*\bp-0\b/)
  })
})
