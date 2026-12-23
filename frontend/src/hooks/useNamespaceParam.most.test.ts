import { describe, expect, it } from 'vitest'
import { MAX_NAMESPACES, namespacesPastTheMost, parseNamespaces, withNamespace } from './useNamespaceParam'

const names = (n: number) => Array.from({ length: n }, (_, i) => `ns-${i}`).join(',')

describe('more namespaces in the address than a list can read', () => {
  it('says when the address holds more than the most, and not at the most or with repeats', () => {
    expect(namespacesPastTheMost(names(MAX_NAMESPACES))).toBe(false)
    expect(namespacesPastTheMost(names(MAX_NAMESPACES + 1))).toBe(true)
    expect(namespacesPastTheMost(`${names(MAX_NAMESPACES)},ns-0, ns-1`)).toBe(false)
    expect(namespacesPastTheMost(null)).toBe(false)
  })

  it('cuts the address to the namespaces it reads, so the address says what the screen shows', () => {
    const next = withNamespace(new URLSearchParams(`namespace=${names(25)}&cluster=c`), parseNamespaces(names(25)))
    expect(next.get('namespace')?.split(',')).toHaveLength(MAX_NAMESPACES)
    expect(next.get('cluster')).toBe('c')
  })
})
