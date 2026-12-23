import { describe, expect, it } from 'vitest'
import { srcSources } from '@/testing/srcFiles'

describe('suggestion lists', () => {
  // the browser's own datalist popup cannot be styled: SuggestInput draws the list
  it('leaves no screen of src with a datalist', () => {
    const found = srcSources().filter((f) => /<datalist\b|<input\b[^>]*\slist=/.test(f.text)).map((f) => f.rel)
    expect(found).toEqual([])
  })
})
