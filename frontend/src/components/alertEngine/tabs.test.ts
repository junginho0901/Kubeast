import { describe, expect, it } from 'vitest'

import { engineTabs } from './tabs'

describe('the engine tabs', () => {
  it('shows the cluster tabs to a reader and the install settings to a manager only', () => {
    expect(engineTabs({ reads: true, manages: false }).map((t) => t.id)).toEqual(['rules', 'silences', 'history'])
    expect(engineTabs({ reads: false, manages: true }).map((t) => t.id)).toEqual(['contacts', 'policy'])
    expect(engineTabs({ reads: false, manages: false })).toEqual([])
  })
})
