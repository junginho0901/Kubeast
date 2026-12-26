import { createElement } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import OverviewTab from './tabs/OverviewTab'

// The overview of a release counts its objects and images: a count that could not be read is "-", never 0.

const ui = vi.hoisted(() => ({ failed: false }))
vi.mock('@tanstack/react-query', () => ({ useQuery: () => (ui.failed ? { data: undefined, isError: true, isLoading: false } : { data: [], isError: false, isLoading: false }) }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

const counts = () => {
  const html = renderToStaticMarkup(createElement(OverviewTab, { detail: { name: 'r', namespace: 'ns', revision: 1, updated: '' } as never }))
  return [...html.matchAll(/tabular-nums[^>]*>([^<]*)</g)].map((m) => m[1])
}

describe('the counts of a release overview', () => {
  it('are "-" when they could not be read, and 0 for an empty answer', () => {
    ui.failed = true
    expect(counts()).toEqual(['-', '-'])
    ui.failed = false
    expect(counts()).toEqual(['0', '0'])
  })
})
