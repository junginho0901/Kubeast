import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { describe, expect, it, vi } from 'vitest'
import { AIMarkdown } from '@/components/AIMarkdown'
import reportModal from '@/components/InvestigationReportModal.tsx?raw'
import optimizationModal from '@/pages/dashboard/modals/OptimizationModal.tsx?raw'

// An investigation report and the optimization answer are text a model wrote: a link in them opens beside the console,
// and raw HTML stays words, since neither has the chat's allow list.

const render = (text: string) => renderToStaticMarkup(createElement(AIMarkdown, null, text))

describe('AIMarkdown', () => {
  it('opens a link in a new tab without telling the page where it came from', () => {
    const html = render('[runbook](https://example.test/runbook)')
    expect(html).toContain('href="https://example.test/runbook"')
    expect(html).toContain('target="_blank"')
    expect(html).toContain('rel="noopener noreferrer"')
  })

  it('a bare address stays letters', () => {
    const html = render('see https://example.test/page')
    expect(html).not.toContain('href=')
    expect(html).toContain('see https://example.test/page')
  })

  it('does not link to a script', () => {
    expect(render('[x](javascript:alert)')).not.toContain('javascript:')
  })

  it('shows raw HTML as nothing that acts', () => {
    const html = render('<script>globalThis.x = 1</script>\n\n<a href="https://example.test/raw">raw</a>\n\ntext')
    expect(html).not.toContain('<script')
    expect(html).not.toContain('href="https://example.test/raw"')
    expect(html).toContain('text')
  })

  it('an image on the console\'s own host keeps its text, another host\'s is a link, and neither is fetched', () => {
    vi.stubGlobal('location', new URL('https://console.example.test/alerts'))
    try {
      for (const src of ['/api/v1/namespaces/shop/secrets/db/yaml', '//console.example.test/x', 'https://console.example.test:8443/x']) {
        const html = render(`![shown](${src})`)
        expect(html).not.toMatch(/<img\b/)
        expect(html).not.toContain('as="image"')
        expect(html).not.toContain('href=')
        expect(html).toContain('<span>shown</span>')
      }
      const other = render('![A chart](https://example.test/a.png)')
      expect(other).not.toMatch(/<img\b/)
      expect(other).not.toContain('as="image"')
      expect(other).toMatch(/<a href="https:\/\/example\.test\/a\.png" target="_blank" rel="noopener noreferrer"[^>]*>A chart<\/a>/)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('an image inside a link is its words, which open the link', () => {
    const html = render('[![Runbook](https://example.test/img.png)](https://example.test/runbook)')
    expect(html).not.toContain('example.test/img.png')
    expect(html).toMatch(/<a href="https:\/\/example\.test\/runbook" target="_blank" rel="noopener noreferrer"[^>]*>Runbook<\/a>/)
    expect(html.match(/<a\b/g)?.length).toBe(1)
  })

  it('keeps tables and ranges as the shared Markdown rules read them', () => {
    const html = render('| a | b |\n|---|---|\n| 1 | 2 |\n\n10~14%')
    expect(html).toContain('<table>')
    expect(html).toContain('10~14%')
  })
})

describe('the windows that show a model\'s text', () => {
  it.each([
    ['the investigation report', reportModal],
    ['the optimization answer', optimizationModal],
  ])('%s goes through AIMarkdown', (_name, source) => {
    expect(source).not.toMatch(/<ReactMarkdown\b/)
    expect(source).toMatch(/<AIMarkdown\b/)
  })
})
