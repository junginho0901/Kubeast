import { describe, expect, it } from 'vitest'
import timelineSrc from './Timeline.tsx?raw'
import searchSrc from './AdvancedSearch.tsx?raw'
import hygieneSrc from './admin/ClusterHygiene.tsx?raw'
import modelUsesSrc from './admin-ai-models/ModelUses.tsx?raw'
import podInfoSrc from '@/components/logs/PodLogView.tsx?raw'

// A pseudo-locale run (words about 40% longer) cut five chosen labels that English and Korean fit: "All namespaces" on
// Change History and Advanced Search, "All severities" on Cluster Hygiene, "100 lines" in the Pod drawer's logs and "Same
// as alert investigations" in a column of AI Models. Four of those fields had a fixed width: each now has it as its
// least, grows with its words in a row that wraps (up to 20rem for a namespace's name) and is as wide as before where
// they fit. AI Models' columns take their width from the grid, so their fields wrap the label instead.

const classOf = (src: string, testId: string) =>
  src.match(new RegExp(`<(?:CustomDropdown|Select)(?:(?!/>)[\\s\\S])*?testId="${testId}"(?:(?!/>)[\\s\\S])*?/>`))?.[0].match(/className="([^"]*)"/)?.[1]

describe('a picker whose label a longer translation cut', () => {
  it('grows from the width it had, and wraps in the AI Models columns', () => {
    expect(classOf(timelineSrc, 'timeline-namespace')).toBe('min-w-[11rem] max-w-xs')
    expect(classOf(searchSrc, 'advanced-search-namespace')).toBe('min-w-48 max-w-xs')
    expect(classOf(podInfoSrc, 'pod-logs-lines')).toBe('min-w-[7rem]')
    expect(hygieneSrc).toMatch(/<div className="min-w-\[11rem\]">\s*<(?:CustomDropdown|Select)[\s\S]{0,40}?options=\{severityOptions\}/)
    const modelUses = modelUsesSrc.match(/<(?:CustomDropdown|Select)(?:(?!\/>)[\s\S])*?testId=\{`model-use-\$\{u\.use\}-select`\}(?:(?!\/>)[\s\S])*?\/>/g) ?? []
    expect(modelUses).toHaveLength(2)
    for (const field of modelUses) expect(field).toMatch(/^\s*wrap$/m)
  })
})
