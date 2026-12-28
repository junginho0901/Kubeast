import { mount, type Mounted } from '@/testing/renderTest'
import { readFileSync } from 'node:fs'
import { createElement, lazy } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import GoToPlace from './GoToPlace'

// The Go to window's code is fetched when it is first opened. A fetch that fails is said in its place.

vi.mock('react-i18next', async (original) => ({ ...(await original<typeof import('react-i18next')>()), useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }) }))

let m: Mounted | null = null
afterEach(async () => {
  await m?.unmount()
  m = null
})

const draw = async (window: () => Promise<{ default: () => null }>, onClose: () => void = () => {}) => {
  const Window = lazy(window)
  m = await mount(createElement('div', { 'data-testid': 'the-page' }, createElement(GoToPlace, { onClose, children: createElement(Window) })) as never)
  await m.settle()
  return m
}

describe('the Go to window\'s place', () => {
  it('leaves the page while its code is on the way', async () => {
    const at = await draw(() => new Promise(() => {}))
    expect(at.find('the-page')).not.toBeNull()
    expect(at.find('goto-failed')).toBeNull()
  })

  it('says its code could not be read, leaves the page, and closes', async () => {
    const onClose = vi.fn()
    const at = await draw(() => Promise.reject(new Error('Failed to fetch dynamically imported module')), onClose)
    expect(at.find('the-page')).not.toBeNull()
    expect(document.body.textContent).toContain('goto.failed')
    const close = at.find('goto-failed-close') ?? (document.body as unknown as { querySelector: (s: string) => never }).querySelector('[data-testid="goto-failed-close"]')
    await at.click(close)
    expect(onClose).toHaveBeenCalled()
  })

  it('is where the console draws the window', () => {
    const layout = readFileSync(new URL('../Layout.tsx', import.meta.url), 'utf8')
    expect(layout).toMatch(/<GoToPlace .*\n\s*<GoToWindow /)
    // said here, so its file does not reload the page (utils/quietImport)
    expect(layout).toContain('const GoToWindow = lazy(() => quietImport(')
  })
})
