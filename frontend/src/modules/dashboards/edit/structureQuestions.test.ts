import { afterEach, describe, expect, it, vi } from 'vitest'

// The question fields of the structure editor, for the dashboard and for a row: added, typed and handed on by Apply.

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../strings', () => ({}))
vi.mock('./VariablesEditor', () => ({ default: () => null }))
vi.mock('@/components/ModalFrame', () => ({ ModalFrame: (p: { children?: unknown; footer?: unknown }) => [p.children, p.footer] }))

import { createElement } from 'react'

import { mount, type FakeNode, type Mounted } from '../renderTest'
import type { Spec } from '../model'
import StructureEditor from './StructureEditor'

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
})

const inputs = (n: FakeNode | null | undefined): FakeNode[] => (!n ? [] : [...(n.nodeName === 'INPUT' ? [n] : []), ...n.childNodes.flatMap(inputs)])

describe('the question fields of the structure editor', () => {
  it('adds a question to the dashboard and to a row and applies what was typed', async () => {
    const onApply = vi.fn()
    const spec = { title: 'd', panels: {}, layout: { rows: [{ title: 'r', panels: [] }] } } as unknown as Spec
    mounted = await mount(createElement(StructureEditor, { spec, cluster: 'kind-a', onApply, onClose: () => {} }))
    for (const [field, text] of [['structure-questions', 'why up?'], ['structure-row-questions', 'which pod?']]) {
      await mounted.click(mounted.find(`${field}-add`))
      const [input] = inputs(mounted.find(field))
      await mounted.change(input, text)
    }
    await mounted.click(mounted.find('structure-apply'))
    const applied = onApply.mock.calls[0][0] as Spec
    expect(applied.questions).toEqual(['why up?'])
    expect(applied.layout.rows?.[0].questions).toEqual(['which pod?'])
  })
})
