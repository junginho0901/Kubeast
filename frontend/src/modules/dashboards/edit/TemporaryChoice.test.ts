import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { describe, expect, it, vi } from 'vitest'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o && 'count' in o ? `${key}:${o.count}` : key) }) }))

import TemporaryChoice from './TemporaryChoice'

const draw = (hours: number | null, maxHours = 168) => renderToStaticMarkup(createElement(TemporaryChoice, { hours, maxHours, onChange: () => undefined }))

describe('the choice to end a new dashboard by itself', () => {
  it('is a switch alone while off', () => {
    const html = draw(null)
    expect(html).toContain('data-testid="settings-temporary-on"')
    expect(html).toContain('aria-checked="false"')
    expect(html).not.toContain('settings-temporary-hours')
  })

  it('shows the hours chosen once on, in the dropdown that took the native select\'s place', () => {
    const html = draw(24, 72)
    expect(html).toContain('checked')
    expect(html).toContain('data-testid="settings-temporary-hours"')
    expect(html).not.toContain('<select')
    expect(html).toContain('dashboards.temporary.choiceDays:1')
  })

  it('draws nothing when no hours can be chosen', () => {
    expect(draw(null, 0)).toBe('')
  })
})
