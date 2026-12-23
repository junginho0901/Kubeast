import { afterEach, describe, expect, it, vi } from 'vitest'

// The Incidents tab's layer, drawn with the real provider and hook beside the inbox: first read failed or refresh failed.

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, o?: { defaultValue?: string }) => o?.defaultValue ?? key, i18n: { language: 'en' } }) }))

import { failure, inbox, screen, unmountScreen } from '@/testing/pageContextScreen'
import { incidentsLayer } from './incidentsLayer'

afterEach(async () => { await unmountScreen(); vi.restoreAllMocks() })

describe('the Alerts screen with the Incidents tab open', () => {
  it('sends the Incidents tab, first read failed or refresh failed, beside the inbox', async () => {
    const first = incidentsLayer({ cluster: 'c1', items: undefined, error: failure(500, 'store down') })
    const kept = incidentsLayer({ cluster: 'c1', items: [], error: failure(500, 'store down') })
    expect((await screen('/alerts', [inbox, first])).overlays.map((l) => l.source)).toEqual(['IncidentList'])
    await unmountScreen()
    const snap = await screen('/alerts', [inbox, kept])
    expect(snap.base?.summary).toBe(inbox.summary)
    expect(snap.overlays[0].summary).toContain('refresh failed')
  })
})
