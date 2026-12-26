import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeRender, fakeUnmount } from '@/testing/fakeHooks'

// A second press after the cluster was registered checks its connection again and registers nothing; a press the server
// answers "Already configured" says that what is entered was not saved.

const seen = vi.hoisted(() => ({ submit: vi.fn(), options: undefined as unknown as { mutationFn: () => Promise<unknown> } }))
vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('@tanstack/react-query', () => ({
  useMutation: (o: { mutationFn: () => Promise<unknown> }) => { seen.options = o; return { mutate: () => {}, isPending: false } },
}))
vi.mock('@/services/api', () => ({ api: { submitSetup: seen.submit } }))

import en from '@/i18n/locales/en.json'
import ko from '@/i18n/locales/ko.json'
import { useClusterSubmit } from './useClusterSubmit'

const conflict = (detail: string) => Object.assign(new Error('x'), { response: { status: 409, data: { detail } } })

// each press draws the hook again, as typing does: what it kept stays, what is entered is read anew
const hook = (text: { value: string }) => () => {
  fakeRender(() => useClusterSubmit({ mode: 'external', kubeconfigText: text.value, navigatingRef: { current: false }, onConnected: () => {}, tr: (_k, d) => d }))
  return seen.options.mutationFn()
}

describe('useClusterSubmit', () => {
  beforeEach(() => { seen.submit.mockReset(); fakeUnmount() })

  it('does not register again what the server already took', async () => {
    seen.submit.mockResolvedValue({ configured: true })
    const press = hook({ value: 'a' })
    await press()
    seen.submit.mockRejectedValue(conflict('Already configured'))
    await expect(press()).resolves.toBeDefined()
    expect(seen.submit).toHaveBeenCalledTimes(1)
  })

  it('says that a changed kubeconfig was not saved', async () => {
    seen.submit.mockResolvedValueOnce({ configured: true }).mockRejectedValue(conflict('Already configured'))
    const text = { value: 'a' }
    const press = hook(text)
    await press()
    text.value = 'b'
    await expect(press()).rejects.toMatchObject({ message: expect.stringContaining('This try saved nothing') })
    expect(seen.submit).toHaveBeenCalledTimes(2)
  })

  it('does not say the input was not saved when the first answer was only lost', async () => {
    seen.submit.mockRejectedValueOnce(new Error('timeout of 20000ms exceeded')).mockRejectedValue(conflict('Already configured'))
    const press = hook({ value: 'a' })
    await expect(press()).rejects.toThrow('timeout')
    await expect(press()).rejects.toMatchObject({ message: expect.stringContaining('This try saved nothing') })
    await expect(press()).rejects.not.toMatchObject({ message: expect.stringContaining('entered here was not saved') })
  })

  it('leaves another conflict in the words of the server', async () => {
    seen.submit.mockRejectedValue(conflict('This cluster is registered as x'))
    await expect(hook({ value: 'a' })()).rejects.toMatchObject({ response: { data: { detail: 'This cluster is registered as x' } } })
  })

  it('has the words in both languages', () => {
    for (const cat of [en, ko] as Array<{ setup: { errors: Record<string, string> } }>) expect(cat.setup.errors.alreadyRegistered).toBeTruthy()
  })
})
