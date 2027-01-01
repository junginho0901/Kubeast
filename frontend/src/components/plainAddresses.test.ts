import { createElement } from 'react'
import { describe, expect, it, vi } from 'vitest'

import { AIMarkdown } from '@/components/AIMarkdown'
import { ChatAnswerMarkdown } from '@/components/ChatAnswerMarkdown'
import { renderToStaticMarkup } from '@/testing/renderMarkup'

vi.mock('@/components/ResourceDetailContext', () => ({ useResourceDetail: () => ({ open: vi.fn() }) }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'default' }) }))
vi.mock('@/hooks/useKnownClusters', () => ({ useKnownClusters: () => [{ id: 'default' }], clusterLabel: () => 'default' }))

const decode = (text: string) =>
  text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, '&')
const anchors = (html: string) => [...html.matchAll(/<a\b[^>]*?\shref="([^"]*)"/g)].map((m) => decode(m[1]))
const words = (html: string) => decode(html.replace(/<[^>]*>/g, ''))
const hosts = (html: string) => [...html.matchAll(/data-testid="link-host">([^<]*)</g)].map((m) => m[1])
const chat = (content: string) => renderToStaticMarkup(createElement(ChatAnswerMarkdown, { content }))

// every way an answer can spell an address without writing a link, and the letters that must stay on the screen
const ADDRESSES = [
  'www.bad.example',
  'https://bad.example/a_b?c=*d*',
  'http://bad.example',
  'HTTPS://BAD.EXAMPLE',
  'someone@bad.example',
  'mailto:someone@bad.example',
  'xmpp:someone@bad.example',
  '<https://bad.example/x>',
  '<someone@bad.example>',
  '<ftp://bad.example>',
]

const PLACES: [string, (words: string) => string][] = [
  ['a paragraph', (w) => `do not open ${w} at all`],
  ['a quote', (w) => `> do not open ${w}`],
  ['a table', (w) => `| name | value |\n|---|---|\n| a | ${w} |`],
  ['a list', (w) => `- one\n- ${w}`],
  ['a heading', (w) => `## ${w}`],
  ['bold', (w) => `**do not open ${w}**`],
  ['struck out', (w) => `~~${w}~~`],
  ['a footnote', (w) => `see[^1]\n\n[^1]: ${w}`],
]

const DRAWN: [string, (text: string) => string][] = [
  ['a chat answer', chat],
  ['a report', (text) => renderToStaticMarkup(createElement(AIMarkdown, { objectLinks: true }, text))],
]

describe.each(DRAWN)('an address written as letters in %s', (_, draw) => {
  it.each(PLACES)('stays letters in %s', (_place, place) => {
    for (const address of ADDRESSES) {
      const box = draw(place(address))
      // a footnote's own two links are on this page
      expect(anchors(box).filter((href) => !href?.startsWith('#')), address).toEqual([])
      expect(words(box), address).toContain(address)
    }
  })

  it('keeps a link written as one, with its host', () => {
    const box = draw('[docs](https://a.example/x) [www.a.example](https://b.example) [https://c.example](https://c.example)')
    expect(anchors(box)).toEqual(['https://a.example/x', 'https://b.example', 'https://c.example'])
    expect(hosts(box)).toEqual([' (a.example)', ' (b.example)'])
  })

  it('keeps reference links, titled and empty ones, and images drawn as links', () => {
    const box = draw('[one][r] [r] [t](https://t.example "title") [](https://e.example) ![pic](https://i.example/p.png) [![in](https://i.example/q.png)](https://o.example)\n\n[r]: https://r.example')
    expect(anchors(box)).toEqual(['https://r.example', 'https://r.example', 'https://t.example', 'https://e.example', 'https://i.example/p.png', 'https://o.example'])
  })

  it.each([
    ['[<https://a.example/x>](https://a.example/x)', 'https://a.example/x', '<https://a.example/x>'],
    ['[docs <https://b.example>](https://a.example)', 'https://a.example', 'docs <https://b.example>'],
    ['[<a@b.example>](mailto:a@b.example)', 'mailto:a@b.example', '<a@b.example>'],
  ])('keeps a link whose words end in <address>: %s', (text, href, written) => {
    const box = draw(text)
    expect(anchors(box)).toEqual([href])
    expect(words(box)).toContain(written)
  })

  it('keeps console links, written either way', () => {
    const box = draw('[web](kubest://pod?name=web&namespace=a) <kubest://pod?name=db&namespace=a>')
    expect(anchors(box)).toEqual(['kubest://pod?name=web&namespace=a', 'kubest://pod?name=db&namespace=a'])
  })

  it('keeps tables, task lists, footnotes and two-tilde strikethrough', () => {
    const box = draw('| a |\n|---|\n| 1 |\n\n- [x] done\n\nnote[^1] ~~gone~~ 10~14% 20~30%\n\n[^1]: text')
    expect(box).toContain('<table')
    expect(box).toContain('type="checkbox"')
    expect(box).toContain('data-footnote-ref')
    expect(box).toContain('<del>gone</del>')
  })
})

describe('an answer on its way', () => {
  it('never draws a link before its closing parenthesis', () => {
    const done = '[docs](https://a.example/x)'
    const answer = `see www.bad.example and <https://bad.example> then ${done} end`
    const closed = answer.indexOf(done) + done.length
    for (let length = 1; length <= answer.length; length++) {
      const drawn = answer.slice(0, length)
      expect(anchors(chat(drawn)), drawn).toEqual(length < closed ? [] : ['https://a.example/x'])
    }
  })

  it('reads the positions where the parser read other letters than the answer', () => {
    // an unclosed comment is written as &lt; before parsing, which moves everything after it
    const box = chat('<!-- open\n\nwww.bad.example [d](https://a.example) <https://bad.example>')
    expect(anchors(box)).toEqual(['https://a.example'])
    expect(words(box)).toContain('www.bad.example d (a.example) <https://bad.example>')
  })
})

describe('text no model wrote', () => {
  it('still links an address written as letters', () => {
    const box = renderToStaticMarkup(createElement(AIMarkdown, { linkAddresses: true }, 'www.a.example <https://b.example> c@d.example'))
    expect(anchors(box)).toEqual(['http://www.a.example', 'https://b.example', 'mailto:c@d.example'])
  })
})
