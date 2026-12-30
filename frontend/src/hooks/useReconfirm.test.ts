import { afterEach, describe, expect, it, vi } from 'vitest'

import { fakeRender, fakeUnmount } from '@/testing/fakeHooks'

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))

import { useReconfirm } from './useReconfirm'

const recent = { response: { status: 403, data: { reason: 'recent_sign_in_required', ways: ['password'] } } }
const page = () => fakeRender(() => useReconfirm())
type Window = { props: { onConfirmed: () => void; onClose: () => void } }

afterEach(() => fakeUnmount())

describe('an action refused until the person says who they are', () => {
  it('opens the window and sends the action again once it is confirmed', () => {
    const retry = vi.fn()
    expect(page().ask(recent, false, retry)).toBe(true)
    const open = page()
    expect(open.asking).toBe(true)
    ;(open.dialog as unknown as Window).props.onConfirmed()
    expect(retry).toHaveBeenCalledTimes(1)
    expect(page().asking).toBe(false)
  })

  it('says to do it again only where nothing of the action is kept', () => {
    page().ask(recent, false, vi.fn())
    expect((page().dialog as unknown as { props: { again: boolean } }).props.again).toBe(true)
    page().ask(recent, false, vi.fn(), vi.fn())
    expect((page().dialog as unknown as { props: { again: boolean } }).props.again).toBe(false)
  })

  it('leaves the action be when the window is closed', () => {
    const retry = vi.fn()
    const cancel = vi.fn()
    page().ask(recent, false, retry, undefined, cancel)
    ;(page().dialog as unknown as Window).props.onClose()
    expect(retry).not.toHaveBeenCalled()
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(page().asking).toBe(false)
  })

  it('does not ask for another failure, or a second time for one sent again', () => {
    expect(page().ask({ response: { status: 403, data: { detail: 'no' } } }, false, vi.fn())).toBe(false)
    expect(page().ask(recent, true, vi.fn())).toBe(false)
    expect(page().asking).toBe(false)
  })
})
