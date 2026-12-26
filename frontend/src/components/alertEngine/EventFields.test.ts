import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

import EventFields from './EventFields'
import { emptyForm } from './model'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string) => k }) }))

const draw = (groupBy: string[]) => renderToStaticMarkup(createElement(EventFields, { form: { ...emptyForm(), kind: 'event', groupBy }, set: () => undefined }))

describe('one alert per', () => {
  it('says what is used when nothing is chosen', () => {
    expect(draw([])).toContain('alertEngine.event.groupByNone')
    expect(draw(['reason'])).not.toContain('alertEngine.event.groupByNone')
  })
})
