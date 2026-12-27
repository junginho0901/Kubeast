import { createElement } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'
import { mount } from '@/testing/renderTest'

const get = vi.hoisted(() => vi.fn())
vi.mock('@/services/api/client', () => ({ client: { get } }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../../strings', () => ({}))

import UsedIn from './UsedIn'

describe('dashboards using a metric', () => {
  it('say with any result that library panels were not checked', async () => {
    get.mockResolvedValue({ data: { items: [{ dashboard_id: 'd', dashboard_title: 'Web', panel: 'p', panel_title: 'Requests' }] } })
    const screen = await mount(createElement(MemoryRouter, {}, createElement(UsedIn, { store: 'prometheus', expr: 'up', cluster: 'c1', mayRead: true })))
    await screen.click(screen.find('explore-used-in-ask'))
    await screen.settle()
    expect(screen.find('explore-used-in-list')).not.toBeNull()
    expect(screen.text()).toContain('dashboards.explore.usedIn.library')
    await screen.unmount()
  })

  it('say the teams were not read, not that nothing was found', async () => {
    get.mockResolvedValue({ data: { items: [], more: true, teams_unread: true } })
    const screen = await mount(createElement(MemoryRouter, {}, createElement(UsedIn, { store: 'prometheus', expr: 'up', cluster: 'c1', mayRead: true })))
    await screen.click(screen.find('explore-used-in-ask'))
    await screen.settle()
    expect(screen.text()).toContain('dashboards.list.teamsUnread')
    expect(screen.text()).not.toContain('dashboards.explore.usedIn.none')
    await screen.unmount()
  })
})
