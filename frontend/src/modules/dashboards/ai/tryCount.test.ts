import { describe, expect, it } from 'vitest'

import { applied, mayTry, NO_TRIES, triesOf, tryKey, type Tries } from './tryCount'

const three = (key: string) => [1, 2, 3].reduce<Tries>((t) => applied(t, key), NO_TRIES)

describe('the count of proposals per question', () => {
  it('stops the fourth of the same words on the same store, and no other question', () => {
    const t = three(tryKey('c', 'loki', 'errors of web'))
    expect(mayTry(t, tryKey('c', 'loki', '  errors   of web '))).toBe(false)
    expect(mayTry(t, tryKey('c', 'loki', 'errors of api'))).toBe(true)
    expect(mayTry(t, tryKey('c', 'prometheus', 'errors of web'))).toBe(true)
    expect(mayTry(t, tryKey('d', 'loki', 'errors of web'))).toBe(true)
  })

  it('counts only what was applied: four different questions all go', () => {
    let t = NO_TRIES
    for (const words of ['a', 'b', 'c', 'd']) {
      expect(mayTry(t, tryKey('c', 'loki', words))).toBe(true)
      t = applied(t, tryKey('c', 'loki', words))
    }
    expect(triesOf(t, tryKey('c', 'loki', 'a'))).toBe(1)
  })

  it('starts again when the box is edited by hand (NO_TRIES), and keeps odd words as words', () => {
    const key = tryKey('c', 'loki', '__proto__')
    expect(mayTry(three(key), key)).toBe(false)
    expect(mayTry(NO_TRIES, key)).toBe(true)
    expect(NO_TRIES.size).toBe(0)
  })
})
