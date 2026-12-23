import { afterEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

import { blankDashboard, settingsForm } from './draft'
import { FieldSelect } from './controls'
import { Field } from './fields'
import SettingsEditor from './SettingsEditor'

// What the settings tab offers for the opening range and the refresh: the calendar ranges (and the fiscal ones where the
// fiscal year does not start in January) and Auto. Read from the dropdowns' own options, as settingsClusterChoices does.

type El = { type: unknown; props: Record<string, unknown> }
const form = settingsForm({ ...blankDashboard('c1'), metadata: { name: 'web', title: 'Web', scope: { cluster: 'c1' } } }, 'shared')

function select(testId: string, f = form): El | undefined {
  const tree = fakeRender(() => SettingsEditor({ form: f, problems: [], onChange: vi.fn(), isNew: false, ownsIt: true, clusters: [] }))
  const fields = elementsOf(tree, (_p, type) => type === Field) as El[]
  const all = fields.flatMap((x) => (typeof x.props.children === 'function' ? elementsOf((x.props.children as (ids: object) => unknown)({}), (_p, type) => type === FieldSelect) : [])) as El[]
  return all.find((d) => d.props.testId === testId)
}
const options = (testId: string, f = form) => (select(testId, f)!.props.options as { value: string; label: string }[])

afterEach(() => fakeUnmount())

describe('the settings tab\'s opening range', () => {
  it('lists the calendar ranges, and the fiscal ones only for a fiscal year that does not start in January', () => {
    const plain = options('settings-range').map((o) => o.value)
    expect(plain).toEqual(expect.arrayContaining(['today', 'previousYear', '5m']))
    expect(plain).not.toContain('thisFiscalYear')
    fakeUnmount()
    const fiscal = options('settings-range', { ...form, fiscalYear: '3' })
    expect(fiscal.map((o) => o.value)).toEqual(expect.arrayContaining(['thisFiscalYear', 'previousFiscalQuarter']))
    expect(fiscal.find((o) => o.value === 'thisFiscalYear')?.label).toBe('dashboards.view.calendar.thisFiscalYear')
    expect(fiscal.find((o) => o.value === 'today')?.label).toBe('dashboards.view.calendar.today')
  })

  it('shows a calendar range the dashboard opens on as that choice, not as a range of its own', () => {
    expect(select('settings-range', { ...form, timeFrom: 'now/d', timeTo: 'now' })!.props.value).toBe('todaySoFar')
  })
})

describe('the settings tab\'s refresh', () => {
  it('offers Auto with its own label', () => {
    const auto = options('settings-refresh').find((o) => o.value === 'auto')
    expect(auto?.label).toBe('dashboards.view.refreshAuto')
  })
})
