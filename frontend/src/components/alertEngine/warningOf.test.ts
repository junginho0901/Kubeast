import { describe, expect, it } from 'vitest'
import en from '@/i18n/locales/en.json'
import { warningOf } from './model'

describe('warningOf', () => {
  it('a name that could not be checked is a line of the catalog, not the bare code', () => {
    expect(warningOf('same_name_unchecked')).toEqual({ key: 'alertEngine.warning.sameNameUnchecked', values: {} })
    expect(en.alertEngine.warning.sameNameUnchecked).toContain('Could not check')
  })
})
