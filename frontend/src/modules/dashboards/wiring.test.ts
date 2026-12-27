import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// The screens have no render test (no DOM in this package), so the lines that join a screen to the pure functions that
// were tested are held here: each says the call a screen must make. A line taken out or turned back fails one of them.
const source = (file: string): string => readFileSync(join(__dirname, file), 'utf8')

describe('what the screens call', () => {
  const frame = source('PanelFrame.tsx')
  it('a table panel is drawn from the view that reads its tables', () => {
    expect(source('panels/TablePanel.tsx')).toMatch(/tableViewOf\(panel, result\)/)
  })
  it('the panel asks for the requests of its own, the earlier span and the pins', () => {
    expect(frame).toMatch(/usePanelResult\(askedRequests\(requests, earlier, pinned\)/)
    expect(frame).toMatch(/assembleRead\(raw, compare, [^\n]*pins, pinned\.length\)/)
  })
  it('the transformations are given the panel kind, and their memo follows the read times and the kind', () => {
    expect(frame).toMatch(/transformResult\(read\.result, panel\.transforms, panel\.kind, panel\.queries\)/)
    expect(frame).toMatch(/\[readAt, read\.readKey, compare, pinned\.length, panel\.transforms, panel\.kind, panel\.queries, places\]/)
  })
  it('the body draws what resultToDraw gives', () => {
    expect(frame).toMatch(/resultToDraw\(kept, read\.result, transformed\)/)
  })
  it('the body is given the drawn result, and the span of the comparison comes from the panel and the range', () => {
    expect(frame).toMatch(/<Body panel=\{panel\} title=\{title\} result=\{result\} /)
    expect(frame).toMatch(/const compare = compareSpan\(panel, ctx\.fromMs, ctx\.toMs\)/)
    expect(frame).toMatch(/earlierRequests\(readPanel, readCtx, compare, readWidth,/)
  })
  it('the title says when the panel was last read, and the inspector gets the requests asked', () => {
    expect(frame).toMatch(/title=\{readTitle\(description \|\| title, readAt,/)
    expect(frame).toMatch(/inspectOf\(askedRequests\(requests, earlier, pinned\), read\.result, readAt,/)
    expect(frame).toMatch(/<QueryInspector inspect=\{[^\n]*\} cluster=\{ctx\.cluster\} \/>/)
  })
  it("the screens where a query is written mark the store's infos on the panel, the dashboard view does not", () => {
    for (const file of ['explore/ExplorePage.tsx', 'explore/split/SplitPane.tsx', 'edit/PanelEditor.tsx']) expect(source(file), file).toMatch(/<PanelFrame\b(?:(?!\/>)[\s\S])*\bmarksInfos\b/)
    expect(source('DashboardViewPage.tsx')).not.toContain('marksInfos')
  })
  it('a read names its frames by the refId of the request this panel sent', () => {
    const use = source('usePanelResult.ts')
    expect(use).toMatch(/refId: requests\[i\]\.refId/)
    expect(use).toMatch(/f\.refId === q\.refId \? f : \{ \.\.\.f, refId: q\.refId \}/)
  })
})
