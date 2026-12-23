import { afterEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({
  Trans: () => null,
  useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o && 'count' in o ? `${key}:${o.count}` : key) }),
}))

import TemporaryChoice from './TemporaryChoice'

afterEach(fakeUnmount)

type Hours = { options: { value: string; label: string }[]; value: string; onChange: (v: string) => void }
const hoursDropdown = (maxHours: number, onChange: (h: number | null) => void): Hours =>
  elementsOf(fakeRender(() => TemporaryChoice({ hours: 24, maxHours, onChange })), (p) => p.testId === 'settings-temporary-hours')[0]!.props as unknown as Hours

describe('the hours a new dashboard may last', () => {
  it('are the usual steps below the most the service allows, and that most', () => {
    const d = hoursDropdown(72, () => undefined)
    expect(d.options.map((o) => o.value)).toEqual(['1', '4', '24', '72'])
    expect(d.options.map((o) => o.label)).toEqual(['dashboards.temporary.choice:1', 'dashboards.temporary.choice:4', 'dashboards.temporary.choiceDays:1', 'dashboards.temporary.choiceDays:3'])
    expect(d.value).toBe('24')
  })

  it('stop at a limit that is not a usual step', () => {
    expect(hoursDropdown(30, () => undefined).options.map((o) => o.value)).toEqual(['1', '4', '24', '30'])
  })

  it('go to the editor as a number, not as the text the dropdown holds', () => {
    const onChange = vi.fn()
    hoursDropdown(72, onChange).onChange('72')
    expect(onChange).toHaveBeenCalledWith(72)
    expect(typeof onChange.mock.calls[0][0]).toBe('number')
  })
})
