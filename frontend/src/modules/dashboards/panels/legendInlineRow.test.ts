import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { describe, expect, it } from 'vitest'

import LegendList from './LegendList'
import { legendLayoutOf } from './legendLayout'

// The pie's legend rows with a value and a percent (inline): a row is one line — the name ends in "…" where it is long and
// the value and the percent stay at its right — unless the panel's legend overflow is "wrap", where the values may drop
// under a long name. A row that wraps by default was 42 px high at 1024 (v090-checks X8 reads at most 24).

const entries = [{ name: 'a-very-long-pod-name-that-does-not-fit-in-a-narrow-panel-at-all', token: 'blue', cols: [{ text: '1.2 GB', num: 1.2 }, { text: '45.0%', num: 45 }] }]

function rowOf(options: Record<string, unknown>) {
  const layout = legendLayoutOf({ options: { legend: { displayMode: 'list', placement: 'right', ...options } } } as never, true)
  const html = renderToStaticMarkup(createElement(LegendList, { entries, layout, heads: ['Value', '%'], inline: true, prefix: 'piechart', menuTestId: 'm' }))
  const li = /<li class="([^"]*)"[^>]*data-testid="piechart-legend-row"/.exec(html)
  expect(li, html).not.toBeNull()
  return { html, li: li![1] }
}

describe('the pie legend row with values', () => {
  it('stays on one line by default, the name cut with an ellipsis and the values kept whole', () => {
    const { html, li } = rowOf({})
    expect(li).toContain('flex-nowrap')
    expect(li).not.toMatch(/(^| )flex-wrap( |$)/)
    expect(html).toContain('min-w-0 truncate')
    for (const m of html.matchAll(/<span class="([^"]*)" data-testid="piechart-legend-value"/g)) expect(m[1]).toContain('shrink-0')
  })

  it('lets the values drop under a long name where the legend overflow is wrap', () => {
    expect(rowOf({ overflow: 'wrap' }).li).toMatch(/(^| )flex-wrap( |$)/)
  })
})
