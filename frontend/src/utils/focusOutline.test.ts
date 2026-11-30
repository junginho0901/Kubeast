import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// A VoiceOver pass found the node map's canvas drawing the browser's own focus ring, 2.89:1 on its card on a Mac, and
// links took the same ring wherever no class gave them one. The console's outline (primary-400, 2px) is the one rule
// for every element a keyboard reaches without a ring of its own; a class that draws one still wins over it.

const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8')

describe('the keyboard focus outline', () => {
  it('is drawn on links and disclosure summaries too, at no specificity of its own', () => {
    const rule = css.match(/:where\(([^)]*)\):focus-visible \{\s*outline: 2px solid var\(--color-primary-400\);\s*outline-offset: 2px;/)
    expect(rule).not.toBeNull()
    const reached = rule![1].split(',').map((s) => s.trim())
    expect(reached).toEqual(expect.arrayContaining(['button', 'input', 'select', 'textarea', 'a[href]', 'summary', "[role='button']", "[role='application']"]))
  })
})
