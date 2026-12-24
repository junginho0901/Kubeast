import { mount } from '@/testing/renderTest'
import { createElement, type ComponentType, type ReactElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'
import { Accordion } from './Accordion'
import { Avatar } from './Avatar'
import { Badge, StatusBadge } from './Badge'
import { statusTone } from './badgeTone'
import { Box } from './Box'
import { Callout } from './Callout'
import { Card } from './Card'
import { Divider } from './Divider'
import { EditorFrame } from './EditorFrame'
import { ListHeader } from './ListHeader'
import { ListItem } from './ListItem'
import { LoadingSection } from './LoadingSection'
import { watchLoading } from './loadingStage'
import { NotificationBadge } from './NotificationBadge'
import { PageBanner } from './PageBanner'
import { PageHead } from './PageHead'
import { ProgressBar } from './ProgressBar'
import { ProgressCircle } from './ProgressCircle'
import { ResultSection } from './ResultSection'
import { SectionHead } from './SectionHead'
import { Skeleton, TableSkeletonRows } from './Skeleton'
import { Stat } from './Stat'
import { Table, TableBody, TableHead, Th } from './Table'
import { RowPager } from './TablePagination'
import { TagGroup } from './TagGroup'
import { ValueChip } from './ValueChip'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})
const html = (element: ReactElement) => renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(MemoryRouter, null, element)))
// the props of a part are checked where screens use them; here only the markup is read
const draw = (part: ComponentType<never>, props: object) => html(createElement(part as ComponentType<object>, props))

describe('waiting', () => {
  afterEach(() => vi.useRealTimers())

  it('a wait shows nothing for 1 s and a note from 5 s', () => {
    vi.useFakeTimers()
    const stages: string[] = []
    const stop = watchLoading((stage) => stages.push(stage))
    vi.advanceTimersByTime(999)
    expect(stages).toEqual([])
    vi.advanceTimersByTime(1)
    expect(stages).toEqual(['shown'])
    vi.advanceTimersByTime(4000)
    expect(stages).toEqual(['shown', 'slow'])
    stop()
  })

  it('a wait that ended is not called back', () => {
    vi.useFakeTimers()
    const stages: string[] = []
    watchLoading((stage) => stages.push(stage))()
    vi.advanceTimersByTime(10_000)
    expect(stages).toEqual([])
  })

  it('LoadingSection is a status that starts empty, then says it waits, then that it takes long', () => {
    expect(draw(LoadingSection, {})).toBe('<div role="status" data-stage="quiet" class="state "></div>')
    expect(draw(LoadingSection, { initialStage: 'shown' })).toContain('animate-spin')
    expect(draw(LoadingSection, { initialStage: 'shown' })).not.toContain('loading-slow')
    expect(draw(LoadingSection, { initialStage: 'slow' })).toContain(en.ui.loading.slow)
  })

  it('the circle stops under reduced motion and then shows its words', () => {
    const out = draw(ProgressCircle, { label: 'Saving', size: 24 })
    expect(out).toContain('motion-reduce:animate-none')
    expect(out).toContain('<span class="sr-only motion-reduce:not-sr-only">Saving</span>')
    expect(draw(ProgressCircle, {})).toContain('aria-hidden="true"')
  })

  it('a bar says its value, held within its range', () => {
    const out = draw(ProgressBar, { 'aria-label': 'Drain', value: 7, max: 5 })
    expect(out).toContain('role="progressbar"')
    expect(out).toContain('aria-valuenow="5"')
    expect(out).toContain('width:100%')
  })

  it('skeletons are unread, but for the one line that says they wait', () => {
    expect(draw(Skeleton, { width: 40 })).toContain('aria-hidden="true"')
    const rows = renderToStaticMarkup(createElement('table', null, createElement('tbody', null, createElement(TableSkeletonRows, { columns: 3, rows: 2, label: 'Loading' }))))
    expect(rows.match(/<tr class="skeleton-row"/g)).toHaveLength(2)
    expect(rows.match(/<td/g)).toHaveLength(6)
    expect(rows).toContain('<span role="status" class="sr-only">Loading</span>')
  })
})

describe('badges and tags', () => {
  it('a badge with an address is a link, a chip takes a tone', () => {
    expect(draw(Badge, { to: '/helm', children: 'x' })).toContain('<a class="badge badge-neutral badge-link" href="/helm"')
    expect(draw(Badge, { href: 'https://cd.example', children: 'x' })).toContain('target="_blank" rel="noreferrer"')
    expect(draw(ValueChip, { tone: 'warning', children: 'v' })).toContain('text-fg-warning-contrast')
    expect(draw(ProgressBar, { 'aria-label': 'p', value: 1, tone: 'informative' })).toContain('bg-bg-informative-solid')
    expect(draw(ProgressBar, { 'aria-label': 'p', value: 1, tone: 'neutral' })).toContain('bg-bg-neutral-solid-muted')
  })

  it('Badge draws its tone and variant', () => {
    expect(draw(Badge, { tone: 'critical', children: 'x' })).toBe('<span class="badge badge-error">x</span>')
    expect(draw(Badge, { tone: 'positive', variant: 'solid', children: 'x' })).toContain('badge-success badge-solid')
    expect(draw(Badge, { truncate: true, children: 'a-very-long-name' })).toContain('title="a-very-long-name"')
  })

  it('a status keeps the colour it had', () => {
    expect(['Running', 'Pending', 'Failed', 'Complete', 'Other'].map(statusTone)).toEqual(['positive', 'warning', 'critical', 'positive', 'informative'])
    expect(['NotReady', 'NotReady,SchedulingDisabled', 'Unavailable', 'Inactive'].map(statusTone)).toEqual(['critical', 'critical', 'critical', 'neutral'])
    expect(draw(StatusBadge, { status: 'Running' })).toBe('<span class="badge badge-success">Running</span>')
    // the words are a node's reading of NotReady; a pod's kind says otherwise, as the Pods list does
    expect(draw(StatusBadge, { status: 'NotReady', tone: 'warning' })).toContain('badge-warning')
    expect(['Unready', 'ActiveDeadlineExceeded'].map(statusTone)).toEqual(['critical', 'critical'])
  })

  it('a count past 99 reads 99+, none draws nothing, and a dot has words', () => {
    expect(draw(NotificationBadge, { count: 120 })).toContain('>99+<')
    expect(draw(NotificationBadge, { count: 0 })).toBe('')
    expect(draw(NotificationBadge, { dot: true, label: 'New alerts' })).toContain('<span class="sr-only">New alerts</span>')
  })

  it('a value chip names its copy button', () => {
    expect(draw(ValueChip, { onCopy: () => {}, children: 'app=a' })).toContain(`aria-label="${en.common.copy}"`)
  })

  it('a tag group leaves out what is not there, separator and all', () => {
    const out = draw(TagGroup, { items: [{ label: 'a' }, false, { label: 'b' }] })
    expect(out.match(/aria-hidden="true"[^>]*>·</g)).toHaveLength(1)
  })
})

describe('notices and boxes', () => {
  it('Callout draws its tone, title and a named dismiss button', () => {
    const out = draw(Callout, { tone: 'warning', title: 'T', onDismiss: () => {}, role: 'alert', children: 'body' })
    expect(out).toContain('class="callout callout-warning"')
    expect(out).toContain('role="alert"')
    expect(out).toContain('<div class="callout-title">T</div>')
    expect(out).toContain(`aria-label="${en.common.close}"`)
    expect(draw(Callout, { tone: 'magic' })).toContain('callout-magic')
  })

  it('PageBanner is a status; solid is for a failure alone', () => {
    expect(draw(PageBanner, { tone: 'warning' })).toContain('role="status"')
    expect(draw(PageBanner, { tone: 'warning', variant: 'solid' })).not.toContain('page-banner-solid')
    expect(draw(PageBanner, { tone: 'critical', variant: 'solid' })).toContain('page-banner-solid')
  })

  it('Card, Box, Stat and the frames keep their shared classes', () => {
    expect(draw(Card, { padding: 'none', fill: true })).toContain('class="card p-0 flex min-h-0 flex-1 flex-col"')
    expect(draw(Box, { title: 'B' })).toContain('class="box p-4"')
    expect(draw(Stat, { label: 'Pods', value: 3 })).toContain('<span class="stat-value">3</span>')
    expect(draw(Stat, { label: 'Pods', value: 3, onPress: () => {}, pressed: true })).toContain('aria-pressed="true"')
    expect(draw(EditorFrame, { kind: 'terminal', height: 200 })).toContain('class="terminal-frame "')
  })

  it('heads and dividers', () => {
    expect(draw(PageHead, { title: 'Pods', actions: 'a' })).toContain('<h1 class="text-screen-title text-fg-neutral">Pods</h1>')
    expect(draw(SectionHead, { title: 'S' })).toContain('<h2')
    expect(draw(ListHeader, { variant: 'boldSolid', children: 'L' })).toContain('list-header-bold')
    expect(draw(Divider, { orientation: 'vertical' })).toContain('aria-orientation="vertical"')
  })

  it('ResultSection alerts on a failure only', () => {
    expect(draw(ResultSection, { title: 'No items', action: 'Retry' })).not.toContain('role=')
    expect(draw(ResultSection, { title: 'Failed', tone: 'critical' })).toContain('role="alert"')
  })

  it('Accordion holds its chevron at the end and says when it is shut', () => {
    const out = draw(Accordion, { title: 'Advanced', description: 'd', children: 'c' })
    expect(out).toContain('<details class="accordion disclosure ">')
    expect(out).toContain('<summary class="list-none" aria-expanded="false">')
    expect(draw(Accordion, { title: 'a', summaryProps: { 'data-testid': 'x' } })).toContain('data-testid="x"')
    expect(out).toContain('accordion-chevron')
    expect(draw(Accordion, { title: 'a', defaultOpen: true })).toContain('open=""')
    expect(draw(Accordion, { title: 'a', disabled: true })).toContain('aria-disabled="true"')
  })

  it('a press opens and shuts it, a given open is followed when it changes, and a parent with onOpenChange decides', async () => {
    const el = (props: object) => createElement(Accordion, { title: 'a', summaryProps: { 'data-testid': 'row' }, ...props })
    const m = await mount(el({ open: false }))
    const shown = () => m.find('row')?.attributes['aria-expanded']
    await m.click(m.find('row'))
    expect(shown()).toBe('true')
    await m.click(m.find('row'))
    expect(shown()).toBe('false')
    await m.render(el({ open: true }))
    expect(shown()).toBe('true')
    await m.click(m.find('row'))
    await m.render(el({ open: true }))
    expect(shown()).toBe('false')
    await m.render(el({ open: undefined }))
    await m.click(m.find('row'))
    await m.render(el({ open: false, onOpenChange: () => {} }))
    await m.click(m.find('row'))
    expect(shown()).toBe('false')
    await m.unmount()
  })

  it('a row is a button, a link or plain, by what it does', () => {
    expect(draw(ListItem, { onPress: () => {}, selected: false, children: 'r' })).toContain('aria-pressed="false"')
    expect(draw(ListItem, { to: '/x', selected: true, children: 'r' })).toContain('aria-current="true"')
    expect(draw(ListItem, { children: 'r' })).toMatch(/^<div class="list-row /)
  })

  it('an avatar without a picture draws the person placeholder, named only when given a name', () => {
    expect(draw(Avatar, {})).toContain('data-placeholder="person"')
    expect(draw(Avatar, {})).toContain('aria-hidden="true"')
    expect(draw(Avatar, { name: 'Kim' })).toContain('role="img" aria-label="Kim"')
  })
})

describe('tables', () => {
  it('a sortable header says the order and holds a button; a plain one does not', () => {
    const table = createElement(Table, { size: 'dense', fixed: true }, createElement(TableHead, null, createElement('tr', null,
      createElement(Th, { sort: 'asc', onSort: () => {} }, 'Name'), createElement(Th, { low: true, align: 'right' }, 'Age'))),
    createElement(TableBody, null))
    const out = renderToStaticMarkup(table)
    expect(out).toContain('class="w-full text-xs table-fixed"')
    expect(out).toContain('aria-sort="ascending"')
    expect(out.match(/<button/g)).toHaveLength(1)
    expect(out).toContain('col-low')
    expect(out).toContain('divide-y')
  })

  it('a header cell takes the size of its table', () => {
    const head = (size: 'page' | 'dense') => renderToStaticMarkup(createElement(Table, { size }, createElement('thead', null, createElement('tr', null, createElement(Th, null, 'A')))))
    expect(head('page')).toContain('class="py-3 px-4 text-left"')
    expect(head('dense')).toContain('class="py-1 px-2 text-left"')
  })

  it('a card and a box hand their ref to the element', () => {
    const ref = { current: null }
    expect(Card({ ref }).props.ref).toBe(ref)
    expect(Box({ ref }).props.ref).toBe(ref)
  })

  it('RowPager draws only past one page', () => {
    expect(draw(RowPager, { page: 0, pages: 1, onPage: () => {} })).toBe('')
    const two = draw(RowPager, { page: 0, pages: 2, onPage: () => {} })
    expect(two).toContain('data-testid="row-pager"')
    expect(two.match(/aria-label=/g)).toHaveLength(2)
  })
})
