import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import en from '../locales/en.json'
import ko from '../locales/ko.json'

// The JSON edit's wiring, read from the sources: the service's check is asked only when Check is pressed, the button
// is for a person who may change the dashboard, and both languages have the words.

const dir = __dirname
const read = (f: string) => readFileSync(join(dir, f), 'utf8')

describe('JsonEditor', () => {
  const editor = read('JsonEditor.tsx')

  it('asks validate in one place, the Check press, and never from an effect or a change', () => {
    expect(editor.match(/dashboardsApi\.validate\(/g)).toHaveLength(1)
    expect(editor).not.toMatch(/useEffect|setTimeout|debounce/i)
    const edit = editor.slice(editor.indexOf('const edit ='), editor.indexOf('const check ='))
    expect(edit).not.toContain('validate')
  })

  it('opens the console code editor and applies only what readText accepts', () => {
    expect(editor).toContain("from '@/components/monaco/CodeEditor'")
    expect(editor.match(/readText\(/g)).toHaveLength(2)
    expect(editor).toMatch(/if \(!read\.ok\)[\s\S]*?return[\s\S]*?onApply\(read\.doc\)/)
  })
})

describe('the editor page', () => {
  const page = read('DashboardEditor.tsx')

  it('shows the open button to who may change the dashboard, in the settings tab', () => {
    expect(page).toMatch(/\{mayChange && <div className="mt-4"><ActionButton[^\n]*editor-json-open/)
    expect(page).toContain('{jsonOpen && <JsonEditor doc={doc} onApply={applyJson}')
  })

  it('writes an applied text through the draft history and the settings form', () => {
    expect(page).toMatch(/const applyJson = \(next: Dashboard\) => \{\s*setDoc\(next\)\s*setSettings\(\(s\) => settingsForm\(next, s\.visibility, s\.teams, s\.editAccess\)\)/)
  })
})

describe('the words', () => {
  const keys = ['open', 'title', 'hint', 'check', 'apply', 'valid', 'problems', 'failed']
  it.each([['en', en], ['ko', ko]])('%s has every key', (_, locale) => {
    const json = (locale as unknown as { dashboards: { edit: { json: Record<string, string> } } }).dashboards.edit.json
    for (const k of keys) expect(json[k], k).toBeTruthy()
  })
})
