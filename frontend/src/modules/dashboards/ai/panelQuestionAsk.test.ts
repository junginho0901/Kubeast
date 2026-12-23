import { describe, expect, it, vi } from 'vitest'

import { askPanelQuestion } from './panelQuestionAsk'

describe('a panel editor chip', () => {
  it('makes one explain_panel request with the chip text as the words, and nothing else', () => {
    const run = vi.fn().mockResolvedValue(undefined)
    askPanelQuestion(run, 'Did this panel change in the last hour?')
    expect(run).toHaveBeenCalledTimes(1)
    expect(run).toHaveBeenCalledWith('explain_panel', 'Did this panel change in the last hour?')
  })

  it('is what the panel editor wires its chips to', async () => {
    const { readFileSync } = await import('node:fs')
    const body = readFileSync(new URL('./AssistParts.tsx', import.meta.url), 'utf8')
    expect(body).toContain('askPanelQuestion(a.run, q)')
  })
})
