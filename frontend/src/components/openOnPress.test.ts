import { describe, expect, it, vi } from 'vitest'
import { elementsOf } from '@/testing/fakeHooks'
import { BUTTONS, HEADER_CELLS, tagsOf, type SourceTag } from '@/testing/sourceTags'
import { nameRow, openOnPress, opensOnKey, rowName } from './openOnPress'
import { VolumeAttachmentTable } from '@/pages/storage/volumeattachments/VolumeAttachmentTable'

// A list row opened its drawer on a click only (WCAG 2.1.1): no Tab stop and no key. The rows now take the Tab order
// and open on Enter or Space through one helper, which leaves a key on a control inside the row to that control.

const row = { tag: 'row' }
const press = (key: string, more: Partial<Parameters<typeof opensOnKey>[0]> = {}) => {
  const preventDefault = vi.fn()
  return { key, target: row, currentTarget: row, repeat: false, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, preventDefault, ...more } as unknown as Parameters<typeof opensOnKey>[0] & { preventDefault: ReturnType<typeof vi.fn> }
}

describe('a row that opens on a press', () => {
  it('takes the Tab order, keeps a table row a row, and reads a box outside a table as a button', () => {
    const props = openOnPress(() => {})
    expect(props.tabIndex).toBe(0)
    expect(props).not.toHaveProperty('role')
    expect(props['data-open-row']).toBe('')
    expect(openOnPress(() => {}, { button: true })).toMatchObject({ role: 'button', tabIndex: 0 })
  })

  it('opens on a click, on Enter and on Space, and Space does not scroll the page', () => {
    const open = vi.fn()
    const props = openOnPress(open)
    props.onClick()
    const enter = press('Enter')
    props.onKeyDown(enter)
    const space = press(' ')
    props.onKeyDown(space)
    expect(open).toHaveBeenCalledTimes(3)
    expect(space.preventDefault).toHaveBeenCalled()
    expect(enter.preventDefault).toHaveBeenCalled()
  })

  it('leaves a key pressed on a button or link inside the row to that control', () => {
    const open = vi.fn()
    const inner = press('Enter', { target: { tag: 'button' } as never })
    openOnPress(open).onKeyDown(inner)
    openOnPress(open).onKeyDown(press(' ', { target: { tag: 'a' } as never }))
    expect(open).not.toHaveBeenCalled()
    expect(inner.preventDefault).not.toHaveBeenCalled()
  })

  it('names a table row from its cells on its own focus, so a screen reader says the row and not only "list box"', () => {
    const cell = (innerText: string) => ({ innerText, textContent: innerText })
    const tr = { tagName: 'TR', cells: [cell('kbd-cm'), cell(''), cell(' 1\n'), cell('9s')], setAttribute: vi.fn() }
    openOnPress(() => {}).onFocus({ target: tr, currentTarget: tr })
    expect(tr.setAttribute).toHaveBeenCalledWith('aria-label', 'kbd-cm, 1, 9s')

    // a focus that arrived on a control inside the row leaves the row's name alone, and a box outside a table is no row
    openOnPress(() => {}).onFocus({ target: { tag: 'button' }, currentTarget: tr })
    const box = { tagName: 'DIV', setAttribute: vi.fn() }
    openOnPress(() => {}, { button: true }).onFocus({ target: box, currentTarget: box })
    expect(tr.setAttribute).toHaveBeenCalledTimes(1)
    expect(box.setAttribute).not.toHaveBeenCalled()
    expect(rowName({ tagName: 'TR', cells: [{ textContent: ' a  b ' }], setAttribute: () => {} })).toBe('a b')
  })

  // D5 VoiceOver: back on a row from the drawer, a name rewritten as the focus arrived (its age went on) was not said
  it('writes a row\'s name only when its cells read differently from the name it has', () => {
    const cell = (innerText: string) => ({ innerText, textContent: innerText })
    const attrs = new Map<string, string>()
    const tr = { tagName: 'TR', cells: [cell('kbd-cm'), cell('39s')], setAttribute: vi.fn((k: string, v: string) => { attrs.set(k, v) }), getAttribute: (k: string) => attrs.get(k) ?? null }
    nameRow(tr)
    nameRow(tr)
    openOnPress(() => {}).onFocus({ target: tr, currentTarget: tr })
    expect(tr.setAttribute.mock.calls).toEqual([['aria-label', 'kbd-cm, 39s']])
    tr.cells[1] = cell('61s')
    nameRow(tr)
    expect(tr.setAttribute.mock.calls.at(-1)).toEqual(['aria-label', 'kbd-cm, 61s'])
    const box = { tagName: 'DIV', setAttribute: vi.fn() }
    nameRow(box)
    expect(box.setAttribute).not.toHaveBeenCalled()
  })

  it('opens nothing on another key, a held key or a key with a modifier', () => {
    const open = vi.fn()
    const props = openOnPress(open)
    for (const e of [press('Tab'), press('a'), press('Escape'), press('Enter', { repeat: true }), press('Enter', { metaKey: true }),
      press('Enter', { ctrlKey: true }), press(' ', { shiftKey: true }), press('Enter', { altKey: true })]) props.onKeyDown(e)
    expect(open).not.toHaveBeenCalled()
  })
})

describe('a list page with the helper', () => {
  const va = (name: string, pv: string | null) => ({ name, attacher: 'csi.example.com', node_name: 'node-1', persistent_volume_name: pv, attached: true, created_at: '2026-11-20T00:00:00Z' })
  const render = (openDetail: (t: { kind: string; name: string }) => void) => VolumeAttachmentTable({
    pagedVolumeAttachments: [va('va-1', 'pv-1'), va('va-2', null)],
    sortedVolumeAttachmentsLength: 2, isLoading: false, sortKey: null, setSortKey: () => {}, sortDir: 'asc', setSortDir: () => {},
    currentPage: 1, setCurrentPage: () => {}, totalPages: 1, rowsPerPage: 25,
    tableBodyRef: { current: null }, theadRef: { current: null }, firstRowRef: { current: null },
    openDetail, tr: (_key, fallback) => fallback,
  })
  const rowsOf = (tree: unknown) => elementsOf(tree, (props, type) => type === 'tr' && 'data-open-row' in props)

  it('opens the row\'s object on Enter, and its PV button keeps its own key and click', () => {
    const openDetail = vi.fn()
    const rows = rowsOf(render(openDetail))
    expect(rows).toHaveLength(2)
    expect(rows.every((r) => r.props.tabIndex === 0 && !('role' in r.props))).toBe(true)

    const first = rows[0]
    const onKeyDown = first.props.onKeyDown as (e: unknown) => void
    onKeyDown(press('Enter', { target: first as never, currentTarget: first as never }))
    expect(openDetail).toHaveBeenCalledTimes(1)
    expect(openDetail.mock.calls[0][0]).toMatchObject({ kind: 'VolumeAttachment', name: 'va-1' })

    // Enter on the PV button inside the row comes to the row as a keydown of that button
    const named = (type: unknown) => (typeof type === 'function' ? type.name : String(type))
    const [pvButton] = elementsOf(first, (props, type) => BUTTONS.includes(named(type)) && typeof props.onClick === 'function')
    onKeyDown(press('Enter', { target: pvButton as never, currentTarget: first as never }))
    expect(openDetail).toHaveBeenCalledTimes(1)
    ;(pvButton.props.onClick as (e: { stopPropagation(): void }) => void)({ stopPropagation: () => {} })
    expect(openDetail).toHaveBeenLastCalledWith({ kind: 'PersistentVolume', name: 'pv-1' })
  })
})

// Every table row of the console that does something on a click is reachable from the keyboard: the row itself
// (openOnPress), or, for the rows listed here, a control in the row that does what the row's click does and takes the
// keys itself — a Tab stop on the row as well would be a second one for the same thing.
const sources = import.meta.glob(['/src/**/*.tsx', '!/src/**/*.test.*', '!/src/components/ui/Table.tsx'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>
const CONTROL_IN_ROW: Record<string, RegExp> = {
  // a pending user's checkbox selects the user, as the row's click does
  '/src/pages/AdminUsers.tsx': /<(?:input\s+type="checkbox"|Checkbox\b[^>]*?)\s+checked=\{isChecked\}/,
  // the release's name links to the page the row's click goes to
  '/src/pages/helm/releases/ReleaseTable.tsx': /<Link to=\{to\}/,
  // a dashboard table's one-click row: the ⋯ in the row opens the menu holding the same links, and takes the keys itself
  '/src/modules/dashboards/panels/TablePanel.tsx': /<ValueMenuButton/,
}

// the rows a click opens, and of those the ones with no key of their own
const clickedRows = (source: string) => tagsOf(source, ['tr']).filter((r) => /\bonClick=|openOnPress\(/.test(r.open))
const rowsWithoutKeys = (source: string) => clickedRows(source).filter((r) => !/openOnPress\(|tabIndex=/.test(r.open)).map((r) => r.open + r.inner)
// a header whose click sorts takes the Tab order through the SortButton in it, and its click and aria-sort from
// sortHeaderProps, so it says the order the table is in; a Th given sort draws the button and says the order, its click
// from onSort or from sortHeaderProps
const SORT_HEAD = /\{\.\.\.sortHead\(/
const TOLD = /\s(?:sort|onSort)=/
const sortingHeaders = (source: string) => tagsOf(source, HEADER_CELLS).filter((h) => /\bonClick=/.test(h.open) || SORT_HEAD.test(h.open) || TOLD.test(h.open))
const drawsItsButton = (h: SourceTag) => h.name === 'Th' && TOLD.test(h.open)
const headersWithoutButton = (source: string) => sortingHeaders(source).filter((h) => !drawsItsButton(h) && !/<SortButton\b/.test(h.inner)).length
const headersWithoutOrder = (source: string) => tagsOf(source, HEADER_CELLS)
  .filter((h) => /<SortButton\b/.test(h.inner) || /\bonClick=/.test(h.open) || TOLD.test(h.open))
  .filter((h) => (drawsItsButton(h) ? !(/\ssort=/.test(h.open) && (/\sonSort=/.test(h.open) || SORT_HEAD.test(h.open))) : !(SORT_HEAD.test(h.open) || /\saria-sort=\{/.test(h.open)))).length

describe('the rows the keyboard reaches', () => {
  it('are every clicked row, the listed ones through the control in them, and a listed one fixed leaves the list', () => {
    const found: Record<string, string[]> = {}
    let read = 0
    for (const [path, source] of Object.entries(sources)) {
      read += clickedRows(source).length
      const rows = rowsWithoutKeys(source)
      if (rows.length > 0) found[path] = rows
    }
    expect(Object.keys(found).sort()).toEqual(Object.keys(CONTROL_IN_ROW).sort())
    for (const [path, rows] of Object.entries(found)) {
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatch(CONTROL_IN_ROW[path])
    }
    expect(read, 'rows a click opens were read').toBeGreaterThan(40)
  })

  it('and every header a click sorts by', () => {
    const found: Record<string, number> = {}
    for (const [path, source] of Object.entries(sources)) {
      const n = headersWithoutButton(source)
      if (n > 0) found[path] = n
    }
    expect(found).toEqual({})
  })

  it('and every such header says the order the table is in', () => {
    const found: Record<string, number> = {}
    let headers = 0
    for (const [path, source] of Object.entries(sources)) {
      headers += sortingHeaders(source).length
      const n = headersWithoutOrder(source)
      if (n > 0) found[path] = n
    }
    expect(found).toEqual({})
    // the sortable headers of the console when aria-sort came (57 files)
    expect(headers).toBeGreaterThanOrEqual(334)
  })

  it('include the boxes of a list page that open the drawer', () => {
    // a box as an element or as the part that draws one; a ListItem pressed through onPress is a button
    const boxOpens = (source: string) => tagsOf(source, ['div', 'Card', 'Box', 'ListItem', 'Stat']).some((b) => /\bonClick=\{\(\) => openDetail\(/.test(b.open))
    const pages = Object.entries(sources).filter(([path, source]) => path.startsWith('/src/pages/') && /\bopenDetail\(/.test(source))
    expect(pages.filter(([, source]) => boxOpens(source)).map(([path]) => path)).toEqual([])
    expect(pages.length, 'pages that open the drawer were read').toBeGreaterThan(40)
    expect(['<div className="p-2" onClick={() => openDetail({ kind })}>', '<Card padding="sm" onClick={() => openDetail({ kind })}>'].map(boxOpens)).toEqual([true, true])
  })

  it('a header is read as a raw cell and as a Th', () => {
    const lacks = (source: string) => [headersWithoutButton(source), headersWithoutOrder(source)]
    expect(lacks("<th onClick={() => sort('a')}>Name</th>")).toEqual([1, 1])
    expect(lacks("<Th onClick={() => sort('a')}>Name</Th>")).toEqual([1, 1])
    expect(lacks("<Th {...sortHead('a')}><SortButton>Name</SortButton></Th>")).toEqual([0, 0])
    expect(lacks("<Th sort={dir} onSort={() => sort('a')}>Name</Th>")).toEqual([0, 0])
    expect(lacks("<Th {...sortHead('a')} sort={dir}>Name</Th>")).toEqual([0, 0])
    expect(lacks("<Th onSort={() => sort('a')}>Name</Th>")).toEqual([0, 1])
    expect(lacks('<Th sort={dir}>Name</Th>')).toEqual([0, 1])
    expect(lacks("<th aria-sort={said} onClick={() => sort('a')}><SortButton>Name</SortButton></th>")).toEqual([0, 0])
    expect(lacks('<th>Name</th>')).toEqual([0, 0])
  })
})
