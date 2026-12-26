import { describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender } from '@/testing/fakeHooks'

const get = vi.hoisted(() => vi.fn(async () => ({ data: { shared: true, unlabelled: 2, rules: [] } })))

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('@/services/api/client', () => ({ client: { get } }))
vi.mock('../../strings', () => ({}))

import { ActionButton } from '@/components/ui/ActionButton'
import UsedInAlerts from './UsedInAlerts'
import { readAlertRulesUsing } from './alertRulesUsing'

const byId = (tree: unknown, id: string) => elementsOf(tree, (p) => (p as Record<string, unknown>)['data-testid'] === id).length

describe('alert rules using a metric, on a shared store with rules it cannot read', () => {
  it('counts them and does not say that no rule reads the metric', async () => {
    expect(await readAlertRulesUsing('c1', 'up')).toEqual({ items: [], unlabelled: 2 })
    const draw = () => fakeRender(() => UsedInAlerts({ store: 'prometheus', expr: 'up', cluster: 'c1', limited: false }))
    const ask = elementsOf(draw(), (_p, type) => type === ActionButton)[0] as unknown as { props: { onClick: () => void } }
    ask.props.onClick()
    await vi.waitFor(() => expect(byId(draw(), 'explore-used-alerts-unlabelled')).toBe(1))
    expect(byId(draw(), 'explore-used-alerts-none')).toBe(0)
  })
})
