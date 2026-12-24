import { describe, expect, it } from 'vitest'
import type { YamlPreviewAnswer } from '@/services/api/types'
import { failedRead, previewLayer, previewView, type PreviewRead } from './yamlPreviewView'

const done = (answer: Partial<YamlPreviewAnswer>): PreviewRead => ({ state: 'done', answer: { diff: '', lines_added: 0, lines_removed: 0, ...answer } })
const refusal = (status: number, detail: string) => ({ response: { status, data: { detail } }, message: 'x' })

describe('what the Preview changes window says', () => {
  it('says reading, refused, failed with the reason, nothing, or the lines', () => {
    expect(previewView({ state: 'reading' })).toEqual({ kind: 'reading' })
    expect(previewView(failedRead(refusal(403, 'no edit')))).toEqual({ kind: 'failed', reason: 'no edit', refused: true })
    expect(previewView(failedRead(refusal(400, 'webhook said no')))).toEqual({ kind: 'failed', reason: 'webhook said no', refused: false })
    expect(previewView(done({ unchanged: true }))).toEqual({ kind: 'none', masked: [] })
    expect(previewView(done({ unchanged: false, diff: '@@\n-a\n+b', lines_added: 1, lines_removed: 1 }))).toMatchObject({ kind: 'diff' })
  })

  it('does not call a Secret with a value written unchanged, since the answer leaves that out', () => {
    expect(previewView(done({ changed_masked: ['data.token'] }))).toEqual({ kind: 'diff', diff: '', masked: ['data.token'] })
    expect(previewView(done({}))).toEqual({ kind: 'none', masked: [] })
  })

  it('tells the chat what the window says, and a failure as a failure rather than an empty answer', () => {
    const base = { kind: 'ConfigMap', namespace: 'n', name: 'c' }
    expect(previewLayer({ ...base, read: { state: 'reading' } })).toMatchObject({ reading: true })
    expect(previewLayer({ ...base, read: failedRead(refusal(403, 'no edit')) })).toMatchObject({ refused: 'no edit' })
    expect(previewLayer({ ...base, read: failedRead(refusal(502, 'down')) })).toMatchObject({ failed: { status: 502, reason: 'down' } })
    expect(previewLayer({ ...base, read: done({ unchanged: true }) })).toMatchObject({ changes: 'none' })
    const long = '+x'.repeat(5000)
    const layer = previewLayer({ ...base, read: done({ diff: long, lines_added: 5000 }) })
    expect((layer.diff as string).length).toBe(4096)
    expect(layer.diff_cut).toBe(true)
  })

  it('puts no diff of a Secret in the chat, only the names of what the text writes', () => {
    const layer = previewLayer({ kind: 'Secret', namespace: 'n', name: 's', read: done({ diff: '@@\n+  token: ***', lines_added: 1, changed_masked: ['data.token'] }) })
    expect(layer).not.toHaveProperty('diff')
    expect(JSON.stringify(layer)).not.toContain('token: ***')
    expect(layer.changed_masked).toEqual(['data.token'])
  })

  it('says a change too large to compare is neither "nothing" nor a diff, to the screen and the chat', () => {
    const read = done({ too_large: true, changed_from: 3500, changed_to: 3500, unchanged: false })
    expect(previewView(read)).toEqual({ kind: 'toolarge', from: 3500, to: 3500, masked: [] })
    expect(previewLayer({ kind: 'ConfigMap', namespace: 'n', name: 'c', read })).toMatchObject({ too_large: true, changed_from_lines: 3500, changed_to_lines: 3500 })
  })

  it('gives the chat a Secret\'s refusal as its kind, never the words an admission webhook may have repeated a value in', () => {
    const words = 'admission webhook denied: value hunter2 is weak'
    const refused = JSON.stringify(previewLayer({ kind: 'Secret', namespace: 'n', name: 's', read: failedRead(refusal(403, words)) }))
    const failed = JSON.stringify(previewLayer({ kind: 'Secret', namespace: 'n', name: 's', read: failedRead(refusal(400, words)) }))
    expect(refused).not.toContain('hunter2')
    expect(failed).not.toContain('hunter2')
    expect(failed).toContain('400')
    expect(JSON.stringify(previewLayer({ kind: 'ConfigMap', namespace: 'n', name: 'c', read: failedRead(refusal(400, words)) }))).toContain('weak')
  })
})
