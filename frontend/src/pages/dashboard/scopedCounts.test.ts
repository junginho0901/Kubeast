import { describe, expect, it } from 'vitest'
import ko from '@/i18n/locales/ko.json'
import source from './DashboardBody.tsx?raw'

// A grant held to namespaces counts its namespaces only; the cards say so.
describe('the overview cards of a namespace-limited person', () => {
  it('say whose counts they are', () => {
    expect(source).toMatch(/overview\?\.scoped && [^\n]*data-testid="overview-scoped"/)
    expect((ko as unknown as { dashboard: { stats: Record<string, string> } }).dashboard.stats.scoped).toBeTruthy()
  })
})
