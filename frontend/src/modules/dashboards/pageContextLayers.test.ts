import { afterEach, describe, expect, it, vi } from 'vitest'

// The layers of the Alerts Rules tab and of the traces RED table, drawn with the real provider and hook beside the base the
// inbox and Explore hold: each is its own layer, and the snapshot the chat would send says why a read failed.

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, o?: { defaultValue?: string }) => o?.defaultValue ?? key, i18n: { language: 'en' } }) }))

import { explore, failure, inbox, screen, unmountScreen } from '@/testing/pageContextScreen'
import { alertRulesLayer } from './alerts/rules/rulesLayer'
import { redTableLayer } from './drilldown/redLayer'

afterEach(async () => { await unmountScreen(); vi.restoreAllMocks() })

describe('the Alerts screen with the Rules tab open', () => {
  it('sends the inbox as the base and the Rules tab as its own layer, whichever read finished first', async () => {
    const rules = alertRulesLayer({ cluster: 'c1', limited: false, error: failure(502, 'prom down'), view: null })
    for (const order of [[inbox, rules], [rules, inbox]]) {
      const snap = await screen('/alerts', order)
      expect(snap.base?.summary).toBe(inbox.summary)
      expect(snap.overlays.map((l) => l.source)).toEqual(['AlertRules'])
      expect(snap.overlays[0].summary).toContain('could not be read (')
      await unmountScreen()
    }
  })
})

describe('the traces screen', () => {
  it('sends the traces RED table beside Explore, failed read with its reason', async () => {
    const snap = await screen('/traces', [explore, redTableLayer({ on: true, cluster: 'c1', rows: null, error: failure(502, 'tempo down') })])
    expect(snap.base?.summary).toBe(explore.summary)
    expect(snap.overlays.map((l) => l.source)).toEqual(['DrilldownRed'])
    expect(snap.overlays[0].data).toMatchObject({ state: 'failed', failed: { status: 502 } })
  })
})
