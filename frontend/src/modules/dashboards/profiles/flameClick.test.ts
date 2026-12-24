import { afterEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({
  Trans: () => null,
  useTranslation: () => ({ t: (key: string) => key }),
}))
vi.mock('../strings', () => ({}))

import FlameView from './FlameView'
import { treeOfRender } from './model'

afterEach(() => fakeUnmount())

const names = ['total', 'main.a', 'main.b']
const tree = treeOfRender({ names, levels: [[0, 100, 0, 0], [0, 60, 60, 1, 0, 40, 40, 2]] })!
const draw = () => fakeRender(() => FlameView({ tree, search: '', valueMode: 'total' }))
const rects = (t: unknown) => elementsOf(t, (p) => p['data-testid'] === 'profile-flame-rect')
const has = (t: unknown, id: string) => elementsOf(t, (p) => p['data-testid'] === id || p.testId === id).length > 0
const click = (shiftKey: boolean) => {
  const frame = rects(draw())[1]!
  ;(frame.props.onClick as (e: { shiftKey: boolean }) => void)({ shiftKey })
  return draw()
}

describe('a click on a Profiles flame frame', () => {
  it('opens its menu, and Shift+click shows the frame alone', () => {
    const plain = click(false)
    expect(has(plain, 'profile-flame-menu')).toBe(true)
    expect(has(plain, 'profile-flame-reset')).toBe(false)
    fakeUnmount()
    const shifted = click(true)
    expect(has(shifted, 'profile-flame-reset')).toBe(true)
    expect(has(shifted, 'profile-flame-menu')).toBe(false)
  })
})
