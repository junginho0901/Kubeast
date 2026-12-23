import { test, expect } from '@playwright/test'
import { CLUSTER, bearer, login, moduleOff } from './dashboards-ui-support'

// Log pins (L6) on the dashboards service's saved views, through the gateway with the real service: a set of pins is a saved view whose
// title, signal and visibility name it, it is listed apart (?pins=true) and left out of the ordinary list, an ordinary save cannot take
// the pins title, and a set is removed by the test. Its own private set only: nothing shared is made. Skips with the reason where the
// dashboards module is off. Written, not run in this wave.

const BASE = '/api/v1/dashboards/saved-views'

test.describe('log pins on the saved views', () => {
  let admin = ''
  let skip = ''
  let made = ''

  test.beforeAll(async ({ request }) => {
    admin = await login(request)
    skip = await moduleOff(request, admin)
  })
  test.afterAll(async ({ request }) => {
    if (made) await request.delete(`${BASE}/${made}`, { headers: bearer(admin), failOnStatusCode: false })
  })
  test.beforeEach(() => { test.skip(!!skip, skip) })

  test('a private set of pins is listed with its state under ?pins=true, not in the ordinary list, and is removed', async ({ request }) => {
    // a set left by an earlier run of a person's own would take the place: the one private set a person has is replaced
    const earlier = await (await request.get(`${BASE}?pins=true`, { headers: bearer(admin) })).json()
    const mine = (earlier.items as { id: string; title: string; cluster: string }[]).find((i) => i.title === 'log-pins:private' && i.cluster === CLUSTER)
    test.skip(!!mine, 'this person already has a private set of pins on this cluster: the test leaves a real one alone')

    const state = { pins: [{ field: 'namespace', value: 'e2e-pin' }, { field: 'json.level' }] }
    const res = await request.post(BASE, { headers: bearer(admin), data: { cluster: CLUSTER, signal: 'logs', title: 'log-pins:private', visibility: 'private', state } })
    expect(res.status(), await res.text()).toBe(201)
    made = (await res.json()).id
    expect(made).toBeTruthy()

    const pins = await (await request.get(`${BASE}?pins=true`, { headers: bearer(admin) })).json()
    const found = (pins.items as { id: string; state: unknown }[]).find((i) => i.id === made)
    expect(found?.state).toEqual(state)

    const ordinary = await (await request.get(BASE, { headers: bearer(admin) })).json()
    expect((ordinary.items as { id: string }[]).some((i) => i.id === made), 'the ordinary list leaves pins out').toBe(false)

    expect((await request.delete(`${BASE}/${made}`, { headers: bearer(admin) })).status()).toBe(204)
    made = ''
  })

  test('the pins title cannot be taken by an ordinary save, and a set of pins keeps to its title, signal and state', async ({ request }) => {
    const ordinary = await request.post(BASE, { headers: bearer(admin), failOnStatusCode: false, data: { cluster: CLUSTER, signal: 'logs', title: 'log-pins:private', visibility: 'private', state: { query: 'x' } } })
    expect(ordinary.status(), 'a pins title with a state that holds no pins').toBe(400)
    const wrongSignal = await request.post(BASE, { headers: bearer(admin), failOnStatusCode: false, data: { cluster: CLUSTER, signal: 'metrics', title: 'log-pins:private', visibility: 'private', state: { pins: [{ field: 'namespace', value: 'a' }] } } })
    expect(wrongSignal.status()).toBe(400)
    const wrongTitle = await request.post(BASE, { headers: bearer(admin), failOnStatusCode: false, data: { cluster: CLUSTER, signal: 'logs', title: 'log-pins:shared', visibility: 'private', state: { pins: [{ field: 'namespace', value: 'a' }] } } })
    expect(wrongTitle.status(), 'the title must match the visibility').toBe(400)
  })
})
