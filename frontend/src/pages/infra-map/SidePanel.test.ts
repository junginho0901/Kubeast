import { createElement } from 'react'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { MemoryRouter } from 'react-router-dom'
import { beforeAll, describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import en from '@/i18n/locales/en.json'
import { podMap, reads, svc } from './fixtures.test-util'
import { buildInfraMap } from './model'
import SidePanel from './SidePanel'
import type { Found } from './view'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})

const model = buildInfraMap(
  reads({
    pods: podMap(Array.from({ length: 140 }, () => ({ health: 1 as const }))),
    services: { items: [svc('kubernetes', null, 'default')] },
    routes: { items: [{ name: 'away', namespace: 'shop', rules: [{ backendRefs: [{ name: 'x', namespace: 'other' }] }] }] },
    clusterWide: false,
  }),
)

const render = (of = model, selected: Found | null = null) => renderToStaticMarkup(
  createElement(
    I18nextProvider,
    { i18n },
    createElement(
      MemoryRouter,
      null,
      createElement(SidePanel, { model: of, selected, onSelect: () => {}, onNamespace: () => {}, podLinesLeft: 0, entryLinesLeft: 3 }),
    ),
  ),
)

describe('the list beside the map', () => {
  let markup = ''
  beforeAll(() => {
    markup = render()
  })

  it('lists a Service with no selector and a route whose backend was not read, which are no problem', () => {
    expect([model.services[0].state, model.entries[0].state]).toEqual(['unknown', 'unknown'])
    expect(markup).toContain('title="kubernetes"')
    expect(markup).toContain('Service · default')
    expect(markup).toContain('title="away"')
    expect(markup).toContain('HTTPRoute · shop')
  })

  it('keeps the state of a row apart from its name, at the end of the row', () => {
    // the name takes the row's room and the state follows it in the list part's suffix, the last thing in the row
    expect(markup).toMatch(/<button [^>]*class="list-row [^"]*"[^>]*><span class="min-w-0 flex-1">(?:(?!<\/button>).)*<\/span><span class="inline-flex shrink-0 [^"]*"><span class="[^"]*">Unknown<\/span><\/span><\/button>/)
  })

  it('keeps the place a selection is announced in, before anything is selected', () => {
    // the sections are parted by dividers now, so the empty box needs no negative margin
    expect(markup).toContain('<div aria-live="polite"></div>')
  })

  it('badges what needs a look, and leaves OK to a screen reader', () => {
    expect(markup).toContain('badge badge-warning')
    // an OK object wears no badge wherever it is listed or selected, and its state is still read
    const healthy = render(buildInfraMap(reads({ pods: podMap([{}]) })), { kind: 'pods', index: 0 })
    expect(healthy).toContain('<span class="sr-only">OK</span>')
    expect(healthy).not.toContain('badge-success')
  })

  it('draws every row with the list part: a larger title on two lines, and no layer checkbox of its own', () => {
    expect(markup).toContain('list-row list-row-large')
    expect(markup).toContain('line-clamp-2')
    expect(markup).not.toContain('type="checkbox"')
  })

  it('leaves no empty line in the card of what has nothing to say of itself', () => {
    const bare = buildInfraMap(reads({ routes: { items: [{ name: 'bare', namespace: 'shop', rules: [] }] } }))
    const out = render(bare, { kind: 'entries', index: 0 })
    expect(out).toContain('infra-map-selected')
    expect(out).not.toMatch(/<p[^>]*><\/p>/)
  })

  it('marks a namespace with a warning or an error by a sign and a word, not by a colour', () => {
    const bad = buildInfraMap(reads({ pods: podMap([{ ns: 'pay', health: 2 }, { ns: 'ops', health: 1 }, { ns: 'ok' }]) }))
    const out = render(bad)
    expect(out).toContain('✕</span><span class="sr-only">Error</span>')
    expect(out).toContain('▲</span><span class="sr-only">Warning</span>')
    expect(out).not.toContain('--color-series')
  })

  it('badges an unknown state as unknown, never as OK', () => {
    const out = render(buildInfraMap(reads({ services: { items: [svc('kubernetes', null, 'default')] } })), { kind: 'services', index: 0 })
    expect(out).toContain('badge badge-neutral">Unknown')
    expect(out).not.toContain('>OK<')
  })

  it('tells a namespace with only unknowns from a healthy one, under an error and a warning', () => {
    const section = (of: typeof model) => render(of).split('data-testid="infra-map-namespaces"')[1].split('</ul>')[0]
    const only = buildInfraMap(reads({ pods: podMap([{ ns: 'fine' }]), services: { items: [svc('away', null, 'unread')] } }))
    const [fine, unread] = section(only).split('<li').slice(1)
    expect(unread).toContain('border-stroke-neutral-contrast')
    expect(unread).toContain('<span class="sr-only">Unknown</span>')
    expect(fine).not.toContain('border-stroke-neutral-contrast')
    expect(fine).not.toContain('Unknown')
    const worse = buildInfraMap(reads({ pods: podMap([{ ns: 'a', health: 2 }, { ns: 'b', health: 1 }]), services: { items: [svc('x', null, 'a'), svc('y', null, 'b')] } }))
    const [a, b] = section(worse).split('<li').slice(1)
    expect([a.includes('✕'), a.includes('Unknown'), b.includes('▲'), b.includes('Unknown')]).toEqual([true, false, true, false])
  })

  it('says which row is the selected one', () => {
    expect(render(model, { kind: 'services', index: 0 })).toContain('aria-current="true"')
    expect(markup).not.toContain('aria-current')
  })

  it('offers the rest of a long list and says how many lines are not drawn', () => {
    expect(markup).toContain('Show more (40 left)')
    expect(markup).toContain('lines not drawn: 3')
  })
})
