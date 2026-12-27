import { describe, expect, it } from 'vitest'

import { offerValues } from './valueOffer'

const values: Record<string, string[]> = { app: ['harbor-api', 'kelp', 'quillfish-web'], namespace: ['reef'] }
const store = (over: { truncated?: boolean; failed?: string } = {}) => ({
  suggest: async (c: { label?: string; prefix: string }) => ({
    items: (values[c.label!] ?? []).filter((v) => v.includes(c.prefix)).map((v) => ({ kind: 'value' as const, label: v, insert: v })), ...over,
  }),
})

describe('the values offered for a filter the store does not have', () => {
  it('names the filter and puts the nearest values in its place', async () => {
    const expr = 'sum(rate(x_total{namespace="reef",app="quillfish"}[5m]))'
    const [offer] = await offerValues(store(), 'A', expr)
    expect([offer.label, offer.value, offer.was]).toEqual(['app', 'quillfish', expr])
    expect(offer.choices[0]).toEqual({ name: 'quillfish-web', expr: expr.replace('"quillfish"', '"quillfish-web"') })
  })
  it('offers nothing for values the store has, a variable, a negation, or a list that was not whole', async () => {
    expect(await offerValues(store(), 'A', 'up{namespace="reef",app="kelp"}')).toEqual([])
    expect(await offerValues(store(), 'A', 'up{app="$app",namespace!="nowhere",pod=~"a.*"}')).toEqual([])
    expect(await offerValues(store({ truncated: true }), 'A', 'up{app="nowhere"}')).toEqual([])
    expect(await offerValues(store({ failed: 'x' }), 'A', 'up{app="nowhere"}')).toEqual([])
  })
})
