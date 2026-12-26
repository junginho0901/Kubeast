import { describe, expect, it } from 'vitest'

import type { Panel, Transform } from '../model'
import type { Frame } from '../queries'
import { transformResult } from '../transforms'
import type { PanelResult } from './common'
import { rowQuestionsOf } from './rowQuestions'

// What "Ask AI about this row" asks, from the answer as the panel draws it (the real transformResult output): the labels of
// the answer that a shown column has, never a value, a number or a hidden column.

const frame: Frame = { refId: 'A', name: 'A', labels: { pod: 'web-1', namespace: 'apps', session_id: 'abc123' }, times: [0, 60], values: [1, 12345.678] }
const answer: PanelResult = { frames: [frame], moreSeries: 0, logs: [], logsTruncated: false }
const draft = (title: string, labels: string) => `${title} | ${labels}`

const ask = (transforms: Transform[] | undefined, options: Record<string, unknown> = {}) => {
  const panel = { kind: 'table', title: 'Pods', queries: [], options, transformations: transforms } as unknown as Panel
  const { result } = transformResult(answer, transforms, 'table', [{ refId: 'A', ext: { format: 'table' } } as never])
  return [...rowQuestionsOf(panel, result, 'Pods', draft).values()]
}

describe('the question of a row', () => {
  it('names the labels of the row and no number, with no transformation', () => {
    expect(ask(undefined)).toEqual(['Pods | namespace=apps, pod=web-1, session_id=abc123'])
  })

  it('R1: a number turned into text is not a label', () => {
    const out = ask([{ id: 'convertFieldType', options: { conversions: [{ targetField: 'Value', destinationType: 'string' }] } }])
    expect(out).toEqual(['Pods | namespace=apps, pod=web-1, session_id=abc123'])
    expect(out.join(' ')).not.toContain('12345')
  })

  it('R2: a column the table does not show is left out', () => {
    expect(ask(undefined, { columns: ['pod', 'namespace'] })).toEqual(['Pods | namespace=apps, pod=web-1'])
  })

  it('R1b: a table with an Organize that hides a column still has its question, without the hidden column', () => {
    const out = ask([{ id: 'organize', options: { excludeByName: { Time: true, session_id: true } } }])
    expect(out).toEqual(['Pods | namespace=apps, pod=web-1'])
  })

  it('a label a transformation renamed is asked by its new name', () => {
    const out = ask([{ id: 'organize', options: { excludeByName: { Time: true, session_id: true }, renameByName: { pod: 'Pod' } } }])
    expect(out).toEqual(['Pods | Pod=web-1, namespace=apps'])
  })

  it('has no question for a table with no label column shown', () => {
    expect(ask([{ id: 'organize', options: { excludeByName: { Time: true, pod: true, namespace: true, session_id: true } } }])).toEqual([])
  })
})

describe('the question of a row kube-state-metrics measured', () => {
  it('names the object, not the exporter\'s Pod, Service and container', () => {
    const labels = { job: 'kube-state-metrics', instance: '10.0.1.5:8080', namespace: 'shop', deployment: 'web', pod: 'kps-kube-state-metrics-6d8f9c7b5-x2x4k', service: 'kps-kube-state-metrics', container: 'kube-state-metrics' }
    const panel = { kind: 'table', title: 'Deployments', queries: [], options: {} } as unknown as Panel
    const { result } = transformResult({ ...answer, frames: [{ ...frame, labels }] }, undefined, 'table', [{ refId: 'A', ext: { format: 'table' } } as never])
    const [said] = [...rowQuestionsOf(panel, result, 'Deployments', draft).values()]
    expect(said).toContain('deployment=web')
    expect(said).not.toMatch(/pod=|service=|container=/)
  })
})
