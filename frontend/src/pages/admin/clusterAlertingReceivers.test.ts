import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import en from '@/i18n/locales/en.json'
import ko from '@/i18n/locales/ko.json'

it('says which receiver target Kubeast writes', () => {
  const source = readFileSync(new URL('./ClusterAlerting.tsx', import.meta.url), 'utf8')
  expect(source).toContain('dataSources.field.amTargetHint')
  expect(source).not.toContain('alert rules and receivers of this cluster')
  for (const catalog of [en, ko] as { dataSources: { field: Record<string, string> } }[]) expect(catalog.dataSources.field.amTargetHint).not.toMatch(/two fields|두 칸/)
})
