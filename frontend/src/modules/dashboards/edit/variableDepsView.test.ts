import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { describe, expect, it, vi } from 'vitest'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

import VariableDeps from './VariableDeps'
import type { Variable } from '../model'

// The Dependencies list of the Variables tab (G-4): each line is indented by how deep the variable sits, so the order the
// variables are worked out in can be seen.

const q = (name: string, expr: string): Variable => ({ name, kind: 'query', query: { fn: 'label_values', expr } })
const html = (variables: Variable[]) => renderToStaticMarkup(createElement(VariableDeps, { variables }))
const lineOf = (markup: string, name: string): string => markup.match(new RegExp(`<li[^>]*data-name="${name}"[^>]*>`))?.[0] ?? ''

describe('the Dependencies list', () => {
  const markup = html([q('cluster', 'up'), q('ns', 'kube_pod_info{cluster="$cluster"}'), q('pod', 'kube_pod_info{namespace="$ns"}')])

  it('indents each variable by its depth', () => {
    expect(lineOf(markup, 'ns')).toContain('padding-left:16px')
    expect(lineOf(markup, 'pod')).toContain('padding-left:32px')
  })

  it('lists only the variables that read another, and draws nothing when none does', () => {
    expect(lineOf(markup, 'cluster')).toBe('')
    expect(html([q('a', 'up'), q('b', 'up')])).toBe('')
  })

  it('marks one that reads a variable defined after it', () => {
    const late = html([q('a', 'up{x="$b"}'), q('b', 'up')])
    expect(late).toContain('data-testid="variable-dep-late"')
    expect(lineOf(late, 'a')).toContain('data-late="b"')
  })
})
