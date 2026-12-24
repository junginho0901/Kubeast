import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { describe, expect, it, vi } from 'vitest'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../../strings', () => ({}))

import UsedInAlerts from './UsedInAlerts'

// "Alert rules using this metric" is not offered to a grant limited to namespaces (it sees part of the cluster, as the Alerts
// screen). What Explore hands it is held by explore/exploreRanMount.test.ts, which draws the page with a run on screen.

describe('alert rules using a metric (9-20)', () => {
  const props = { store: 'prometheus', expr: 'up', cluster: 'c1' }

  it('draws its button for a grant of the whole cluster and nothing for a limited one', () => {
    expect(renderToStaticMarkup(createElement(UsedInAlerts, { ...props, limited: false }))).toContain('data-testid="explore-used-alerts-ask"')
    expect(renderToStaticMarkup(createElement(UsedInAlerts, { ...props, limited: true }))).toBe('')
  })
})
