import { mount } from '@/testing/renderTest'
import { createElement } from 'react'
import { describe, expect, it } from 'vitest'

import { PageBanner } from './PageBanner'
import { PageBannerSlot } from './pageBannerSlot'

describe('where a page banner is drawn', () => {
  it('goes to the slot Layout gives, and stays where it is written without one or when sticky', async () => {
    const slot = document.createElement('div')
    const banner = (props: object) => createElement(PageBanner, { tone: 'warning', 'data-testid': 'band', ...props } as never, 'words')
    const m = await mount(createElement(PageBannerSlot, { value: slot }, banner({})) as never)
    expect([m.container.textContent, slot.textContent]).toEqual(['', 'words'])
    await m.render(createElement(PageBannerSlot, { value: slot }, banner({ sticky: true })) as never)
    expect([m.container.textContent, slot.textContent]).toEqual(['words', ''])
    await m.render(banner({}) as never)
    expect(m.container.textContent).toBe('words')
    await m.unmount()
  })
})
