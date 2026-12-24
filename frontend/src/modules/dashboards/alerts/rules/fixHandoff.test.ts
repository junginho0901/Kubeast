import { describe, expect, it } from 'vitest'

import { fixHandoff } from './fixHandoff'

describe('the Rules tab fix hand-off', () => {
  it('goes to /ai-chat with the text as the draft, and carries nothing to send', () => {
    const [to, options] = fixHandoff('the rule')
    expect(to).toBe('/ai-chat')
    expect(options).toEqual({ state: { draft: 'the rule' } })
  })

  it('does not open the floating chat', async () => {
    const { readFileSync } = await import('node:fs')
    const body = readFileSync(new URL('./AlertRulesTab.tsx', import.meta.url), 'utf8')
    expect(body).not.toContain('openFloatingChatWith')
    expect(body).toContain('fixHandoff(')
  })
})
