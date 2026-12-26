import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o ? `${key} ${JSON.stringify(o)}` : key) }) }))
vi.mock('./strings', () => ({}))

import { createElement } from 'react'

import { mount, type Mounted } from './renderTest'
import VariablesBar from './VariablesBar'
import type { ResolvedVariable } from './variableState'

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
})

describe('a value of the address the list does not hold', () => {
  it('is said above the panels, for a hidden variable too', async () => {
    const v = { name: 'pod', label: 'pod', kind: 'query', hide: 2, multi: false, includeAll: false, options: [{ text: 'web-0', value: 'web-0' }], value: ['web-0'], text: ['web-0'], dropped: { from: 'address', values: ['web-1'] } } as unknown as ResolvedVariable
    mounted = await mount(createElement(VariablesBar, { variables: [v], onChange: () => undefined }))
    const said = (mounted as unknown as { container: { textContent: string } }).container.textContent
    expect(said).toContain('dashboards.variables.notListed {"name":"pod","values":"web-1","shown":"web-0"}')
  })
})
