import { describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender } from '@/testing/fakeHooks'

vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  ...(await import('@/testing/fakeHooks')).fakeHooks,
  useImperativeHandle: (ref: { current: unknown } | null, make: () => unknown) => { if (ref) ref.current = make() },
}))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string, o?: Record<string, string>) => (o ? `${k} ${Object.values(o).join(' ')}` : k) }) }))

import { NotPut, type Held } from './NotPut'

const lines = (held: Held) => elementsOf(fakeRender(() => NotPut({ held, onQuery: () => {} })), (p) => p.role === 'status')
  .map((e) => [e.props.children].flat().filter(Boolean).join(''))

const held = (ref: string) => ({ ref_id: ref, names: ['shop'], expr: 'up', choices: [] })

describe('what was held back or kept', () => {
  it('names the query of each line where the panel has more than one', () => {
    const shown = lines({ namespaces: [held('A'), held('B')], labelled: true })
    expect(shown[0]).toContain('dashboards.ai.ofQuery A')
    expect(shown[1]).toContain('dashboards.ai.ofQuery B')
    expect(lines({ namespaces: [held('A')] })[0]).not.toContain('ofQuery')
  })

  it('says a kept name is not in the list only when it is not, and which name the words hold', () => {
    const [unseen] = lines({ kept: [{ ref_id: 'A', names: ['shop'], named: [], unseen: true, choices: [] }] })
    expect(unseen).toContain('dashboards.ai.namespaceKeptUnseen')
    expect(unseen).not.toContain('namespaceKeptNamed')
    const [other] = lines({ kept: [{ ref_id: 'A', names: ['shop', 'web'], named: ['shop-api'], unseen: false, choices: [] }] })
    expect(other).toContain('dashboards.ai.namespaceKept shop, web')
    expect(other).toContain('dashboards.ai.namespaceKeptNamed shop-api')
    expect(other).not.toContain('namespaceKeptUnseen')
  })

  it('offers the namespace label and the values the store has, each as its query', () => {
    const onQuery = vi.fn()
    const held: Held = {
      elsewhere: [{ ref_id: 'A', name: 'reef', label: 'app', was: 'up{app="reef"}', expr: 'up{namespace="reef"}' }],
      values: [{ ref_id: 'B', label: 'pod', value: 'kelp', was: 'up{pod="kelp"}', choices: [{ name: 'kelp-0', expr: 'up{pod="kelp-0"}' }] }],
    }
    const tree = fakeRender(() => NotPut({ held, onQuery }))
    for (const id of ['ai-namespace-elsewhere-go', 'ai-value-choice']) (elementsOf(tree, (p) => p['data-testid'] === id)[0].props.onClick as () => void)()
    expect(onQuery.mock.calls).toEqual([['A', 'up{namespace="reef"}'], ['B', 'up{pod="kelp-0"}']])
    expect(lines(held)[0]).toContain('dashboards.ai.namespaceElsewhere reef app')
  })

  it('shows a query held for a name in angle brackets with the button that puts it in', () => {
    const onQuery = vi.fn()
    const expr = 'up{pod="<pod>"}'
    const tree = fakeRender(() => NotPut({ held: { fill: [{ ref_id: 'A', names: ['<pod>'], expr }] }, onQuery }))
    const one = (id: string) => elementsOf(tree, (p) => p['data-testid'] === id)
    expect(one('ai-fill-in')).toHaveLength(1)
    expect(lines({ fill: [{ ref_id: 'A', names: ['<pod>'], expr }] })[0]).toContain('<pod>')
    expect(elementsOf(tree, (_, t) => t === 'code').map((e) => e.props.children)).toEqual([expr])
    const [button] = one('ai-fill-in-put')
    // the button is told apart from another box's by the sentence above it
    const [line] = elementsOf(tree, (p) => p.role === 'status')
    expect(line.props.id).toBeTruthy()
    expect((button.props as Record<string, unknown>)['aria-describedby']).toBe(line.props.id)
    ;(button.props as { onClick: () => void }).onClick()
    expect(onQuery).toHaveBeenCalledWith('A', expr)
  })
})
