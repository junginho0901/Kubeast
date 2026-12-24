import { describe, expect, it } from 'vitest'
import { FIELDS, tagsOf } from '@/testing/sourceTags'
import { srcSources } from '@/testing/srcFiles'

const listed = (src: string) => /<datalist\b/.test(src) || tagsOf(src, FIELDS).some((f) => /\slist=/.test(f.open))

describe('suggestion lists', () => {
  // the browser's own datalist popup cannot be styled: SuggestInput draws the list
  it('leaves no screen of src with a datalist', () => {
    const screens = srcSources().filter((f) => f.rel.endsWith('.tsx'))
    expect(screens.filter((f) => listed(f.text)).map((f) => f.rel)).toEqual([])
    expect(screens.flatMap((f) => tagsOf(f.text, FIELDS)).length, 'fields were read').toBeGreaterThan(20)
  })

  it('knows a field that names one, raw or a part', () => {
    expect(['<input list="a" />', '<TextField onChange={(e) => set(e)} list="a" />', '<datalist id="a">'].map(listed)).toEqual([true, true, true])
    expect(['<input value={list} />', '<Select options={list} />'].map(listed)).toEqual([false, false])
  })
})
