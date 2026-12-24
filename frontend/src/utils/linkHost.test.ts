import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { AIMarkdown } from '@/components/AIMarkdown'
import { ChatAnswerMarkdown } from '@/components/ChatAnswerMarkdown'
import { ExternalHttpLink } from '@/components/ExternalHttpLink'
import { linkHost, textOf } from './linkHost'

// A model or an alert's sender writes a link's words and its address, so the words can name one site and the link open
// another: a link to another host shows that host after its words, unless the words are that address.

afterEach(() => {
  vi.unstubAllGlobals()
})

const atConsole = () => vi.stubGlobal('location', new URL('https://console.example.test/ai-chat'))

describe('linkHost', () => {
  it.each([
    ['words that name a page', 'https://example.test/docs', 'docs', 'example.test'],
    ['words that are another address', 'https://other.example.test/login', 'https://example.test/login', 'other.example.test'],
    ['words that hold the host after another one', 'https://example.test.other.example/x', 'example.test', 'example.test.other.example'],
    ['a port that is not the scheme\'s own', 'https://example.test:8443/x', 'example.test', 'example.test:8443'],
    ['an address in another script, shown as the host it is', 'https://аpple.example/', 'https://аpple.example/', 'xn--pple-43d.example'],
    ['an address with a user part, which opens the host after it', 'https://example.test@other.example/', 'https://example.test@other.example/', 'other.example'],
    ['words with a user part in front of the host', 'https://other.example/', 'example.test@other.example', 'other.example'],
    ['words of no letters (an image)', 'https://example.test/', '', 'example.test'],
  ])('%s: the host is shown', (_name, href, words, host) => {
    atConsole()
    expect(linkHost(href, words)).toBe(host)
  })

  it.each([
    ['a bare address', 'https://example.test/docs', 'https://example.test/docs'],
    ['a bare address in other capitals', 'https://example.test/', 'HTTPS://Example.Test/'],
    ['an address GFM linked from www.', 'http://www.example.test', 'www.example.test'],
    ['words that are the host and path', 'https://example.test/docs', 'example.test/docs'],
    ['words that are the host only', 'https://example.test/docs/a', 'example.test'],
    ['the host with its port', 'http://example.test:8080/', 'example.test:8080'],
  ])('%s: nothing is added', (_name, href, words) => {
    atConsole()
    expect(linkHost(href, words)).toBeNull()
  })

  it('a relative address opens the console and adds nothing', () => {
    atConsole()
    for (const href of ['/api/v1/pods', 'pods?namespace=shop', '//console.example.test/x', '?q=1']) expect(linkHost(href, 'pods')).toBeNull()
  })

  it('an address on the console\'s own host adds nothing, the same host on another port shows it', () => {
    atConsole()
    expect(linkHost('https://console.example.test/pods', 'pods')).toBeNull()
    expect(linkHost('https://CONSOLE.example.test.:443/pods', 'pods')).toBeNull()
    expect(linkHost('https://console.example.test:8443/pods', 'pods')).toBe('console.example.test:8443')
  })

  it('a relative address without a page to read it against adds nothing, an absolute one shows its host', () => {
    expect(globalThis.location).toBeUndefined()
    expect(linkHost('/api/v1/pods', 'pods')).toBeNull()
    expect(linkHost('https://example.test/', 'docs')).toBe('example.test')
  })

  it('another scheme adds nothing', () => {
    atConsole()
    for (const href of ['mailto:ops@example.test', 'kubest://pod?ns=default&name=web', '#user-content-fn-1', 'javascript:alert(1)', 'data:text/html,x', '', null, undefined]) {
      expect(linkHost(href, 'words')).toBeNull()
    }
  })

  it('reads the words of nested elements', () => {
    expect(textOf(['see ', createElement('strong', null, 'the ', createElement('em', null, 'docs')), 2])).toBe('see the docs2')
    expect(textOf(createElement('img', { alt: 'chart' }))).toBe('')
    expect(textOf(null)).toBe('')
  })
})

const HOST = (host: string) => `<span class="text-xs text-fg-neutral-muted" data-testid="link-host"> (${host})</span>`

describe.each([
  ['a chat answer', (md: string) => renderToStaticMarkup(createElement(ChatAnswerMarkdown, { content: md }))],
  ['an investigation report or the optimization answer', (md: string) => renderToStaticMarkup(createElement(AIMarkdown, null, md))],
])('%s', (_name, render) => {
  it('shows the host after words that do not say it, outside the link', () => {
    atConsole()
    expect(render('Read [the runbook](https://other.example.test/runbook).')).toContain(`>the runbook</a>${HOST('other.example.test')}.`)
    expect(render('[**docs**](https://example.test/)')).toContain(`</strong></a>${HOST('example.test')}`)
  })

  it('adds nothing to a bare address, a console address or a resource link', () => {
    atConsole()
    for (const md of ['See https://example.test/docs.', '[https://example.test/docs](https://example.test/docs)', '[pods](/pods)', '[pods](https://console.example.test/pods)', '[web](kubest://pod?ns=default&name=web)']) {
      expect(render(md)).not.toContain('link-host')
    }
  })
})

describe('an address the console did not write', () => {
  it('shows the host after the label beside the link', () => {
    atConsole()
    const html = renderToStaticMarkup(createElement(ExternalHttpLink, { url: 'https://prometheus.example.test/graph?g0.expr=up', children: 'Source query' }))
    expect(html).toMatch(/^<span class="inline-flex items-center gap-1"><a href="https:\/\/prometheus\.example\.test\/graph\?g0\.expr=up" [^>]*>.*Source query<\/a><span class="text-xs text-fg-neutral-muted" data-testid="link-host">\(prometheus\.example\.test\)<\/span><\/span>$/)
  })

  it('a label that is the address adds nothing, and words not linked add nothing', () => {
    atConsole()
    expect(renderToStaticMarkup(createElement(ExternalHttpLink, { url: 'https://am.example.test/', children: 'am.example.test' }))).not.toContain('link-host')
    expect(renderToStaticMarkup(createElement(ExternalHttpLink, { url: 'javascript:alert(1)', children: 'Alert sender' }))).not.toContain('link-host')
  })
})
