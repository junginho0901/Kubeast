import { describe, expect, it } from 'vitest'
import en from '../locales/en.json'
import ko from '../locales/ko.json'

describe('the value menu', () => {
  it('has its name in both of the module catalogs', () => {
    expect(en.dashboards.links.valueActions).toBeTruthy()
    expect(ko.dashboards.links.valueActions).toBeTruthy()
  })
})
