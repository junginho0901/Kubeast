import { describe, expect, it } from 'vitest'

import { BULK_MAX } from '@/utils/bulkRun'
import { bulkKey, isChosen, liveChoice, pageToggled, toggled, withoutGone, withoutReplaced, type BulkChoice, type BulkTarget } from './bulkSelection'

const pod = (name: string, createdAt = '2026-12-20T00:00:00Z', namespace = 'shop'): BulkTarget => ({ namespace, name, createdAt })
const none: BulkChoice = new Map()

describe('the choice of rows', () => {
  it('is keyed by namespace/name and the creation time: a pod made later under the same name is not the chosen one', () => {
    const chosen = toggled(none, pod('db-0'))
    expect(isChosen(chosen, pod('db-0'))).toBe(true)
    expect(isChosen(chosen, pod('db-0', '2026-12-20T01:00:00Z'))).toBe(false)
    expect(isChosen(chosen, pod('db-0', undefined, 'other'))).toBe(false)
    expect(bulkKey(pod('db-0'))).toBe('shop/db-0')
  })

  it('drops an entry the live rows show as another object, and leaves the others', () => {
    const chosen = toggled(toggled(none, pod('db-0')), pod('db-1'))
    const live = withoutReplaced(chosen, [pod('db-0', '2026-12-20T05:00:00Z'), pod('db-1')])
    expect([...live.keys()]).toEqual(['shop/db-1'])
    // nothing replaced: the same map comes back, so nothing renders again
    expect(withoutReplaced(chosen, [pod('db-0'), pod('db-1')])).toBe(chosen)
    // a chosen row that is not in the live rows (another page, gone) stays
    expect(withoutReplaced(chosen, [])).toBe(chosen)
  })

  it('takes at most 50 and drops one with the same press', () => {
    let choice = none
    for (let i = 0; i < 60; i++) choice = toggled(choice, pod(`p-${i}`))
    expect(choice.size).toBe(BULK_MAX)
    expect(isChosen(choice, pod('p-55'))).toBe(false)
    expect(toggled(choice, pod('p-3')).size).toBe(BULK_MAX - 1)
  })

  it('chooses the whole page, as many as fit, and drops the whole page when all of it was chosen', () => {
    const page = Array.from({ length: 30 }, (_, i) => pod(`a-${i}`))
    const other = Array.from({ length: 30 }, (_, i) => pod(`b-${i}`))
    let choice = pageToggled(none, page)
    expect(choice.size).toBe(30)
    choice = pageToggled(choice, other)
    expect(choice.size).toBe(BULK_MAX)
    expect(other.filter((t) => isChosen(choice, t))).toHaveLength(20)
    // the first page is all chosen: pressing the box of it drops that page and keeps the other's
    choice = pageToggled(choice, page)
    expect(page.some((t) => isChosen(choice, t))).toBe(false)
    expect(choice.size).toBe(20)
  })
})

describe('what the action window may send', () => {
  const chosen = toggled(toggled(none, pod('db-0')), pod('db-1'))

  it('drops a row the whole list no longer holds, and a row of the same name made since', () => {
    const live = liveChoice(chosen, [pod('db-1', '2026-12-20T09:00:00Z')], true)
    expect([...live.keys()]).toEqual([])
    const kept = liveChoice(chosen, [pod('db-0'), pod('db-1')], true)
    expect(kept).toBe(chosen)
  })

  it('keeps a row the list shows only a part of, since it cannot say it is gone (the send is held by the creation time)', () => {
    expect(liveChoice(chosen, [pod('other')], false)).toBe(chosen)
    expect(withoutGone(chosen, [pod('db-0')]).size).toBe(1)
  })

  it('does not count a row that left as chosen when it is shown again', () => {
    const gone = liveChoice(chosen, [pod('db-1')], true)
    expect(isChosen(gone, pod('db-0'))).toBe(false)
    expect(isChosen(gone, pod('db-1'))).toBe(true)
  })
})
