import { afterEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({
  Trans: () => null,
  useTranslation: () => ({ t: (key: string) => key }),
}))

vi.mock('./strings', () => ({}))

import TemporaryChoice from './edit/TemporaryChoice'
import { LogTail } from './alerts/enrich/EnrichParts'

afterEach(fakeUnmount)

// The two lists that sit where the room below can run out turn up on their own: the alert window's container choice
// (inside the window's scroll box) and the new dashboard's hours (at the end of the settings tab).

describe('the lists that open upward when they must', () => {
  it('the hours of a new dashboard take placement auto', () => {
    const tree = fakeRender(() => TemporaryChoice({ hours: 24, maxHours: 72, onChange: () => undefined }))
    expect(elementsOf(tree, (p) => p.testId === 'settings-temporary-hours')[0]!.props.placement).toBe('auto')
  })

  it('the container choice of the alert window\'s log takes placement auto', () => {
    const tree = fakeRender(() => LogTail({ text: 'a\nb', containers: ['app', 'sidecar'], chosen: 'app', onChoose: () => undefined }))
    expect(elementsOf(tree, (p) => p.testId === 'enrich-log-container')[0]!.props.placement).toBe('auto')
  })
})
