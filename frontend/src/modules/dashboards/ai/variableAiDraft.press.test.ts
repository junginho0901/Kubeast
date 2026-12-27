import { beforeEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount, textsOf } from '@/testing/fakeHooks'

const post = vi.hoisted(() => vi.fn())

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, o?: object) => (o ? `${key} ${JSON.stringify(o)}` : key) }) }))
vi.mock('@/services/api/client', () => ({ client: { post } }))
vi.mock('@/utils/uiLang', () => ({ uiLang: () => 'en' }))
vi.mock('./useViewAssist', () => ({ useViewAssistAccess: () => ({ explain: true, fix: true }) }))
vi.mock('@/hooks/useAccessibleClusterSelection', () => ({ useClusterList: () => ({ data: [{ id: 'c1', display_name: 'Blue' }, { id: 'c2', display_name: 'Green' }] }) }))

import { variableForm } from '../edit/draft'
import { Field } from '@/components/ui/Field'
import VariableAiDraft from './VariableAiDraft'

// A press waits for the label and metric names, and says what the AI was not sent and what was left out.

type Props = Parameters<typeof VariableAiDraft>[0]
type El = { type: unknown; props: Record<string, unknown> }
const set = vi.fn()
const ensure = vi.fn()
let props: Props
const base = (): Props => ({ cluster: 'c1', scopeCluster: 'c1', form: variableForm(), setForm: set, ensure, context: { labels: [], metrics: [], otherNames: [], isNew: true, nameTyped: false } })
const draw = () => fakeRender(() => VariableAiDraft(props))
const all = (): El[] => {
  const tree = draw()
  const fields = elementsOf(tree, (_p, type) => type === Field) as El[]
  return [...elementsOf(tree, () => true), ...fields.flatMap((f) => elementsOf((f.props.children as (ids: object) => unknown)({}), () => true))] as El[]
}
const find = (id: string) => all().find((e) => e.props['data-testid'] === id)
const textOf = (id: string) => textsOf(find(id)).join(' ')
const press = async () => {
  ;(find('variable-ai-text')!.props.onChange as (e: unknown) => void)({ target: { value: 'pick a namespace' } })
  ;(find('variable-ai-draft')!.props.onClick as () => void)()
  draw()
  await new Promise((r) => setTimeout(r, 0))
}
const answer = (over: object = {}) => ({ data: { say: 'Done.', actions: [], ask: [], dropped: [], invalid: false, tries: 0, ...over } })

beforeEach(() => {
  fakeUnmount()
  post.mockReset()
  set.mockReset()
  ensure.mockReset()
  props = base()
})

describe('a press while the names are on the way', () => {
  it('asks for them and sends nothing until they are there, then sends them', async () => {
    post.mockResolvedValue(answer())
    props.reading = true
    await press()
    expect(ensure).toHaveBeenCalled()
    expect(post).not.toHaveBeenCalled()
    props = { ...props, reading: false, context: { ...props.context, labels: ['namespace'], metrics: ['up'] } }
    draw()
    await new Promise((r) => setTimeout(r, 0))
    expect(post).toHaveBeenCalledTimes(1)
    expect(post.mock.calls[0][1]).toMatchObject({ labels: ['namespace'], metrics: ['up'] })
  })
})

describe('what a press tells beside the model\'s sentence', () => {
  it('says the names could not be read', async () => {
    post.mockResolvedValue(answer())
    props.labelRead = { items: [], truncated: false, failed: 'boom' }
    props.metricRead = { items: [], truncated: false, failed: 'budget' }
    await press()
    expect(textOf('variable-ai-notes')).toContain('dashboards.aiDraftView.labelsUnread')
    expect(textOf('variable-ai-notes')).toContain('boom')
    expect(textOf('variable-ai-notes')).toContain('dashboards.aiDraftView.metricsUnread')
    const lists = [expect.objectContaining({ of: 'labels', state: 'failed' }), expect.objectContaining({ of: 'metrics', state: 'failed' })]
    expect(post.mock.calls[0][1]).toMatchObject({ facts: { lists } })
  })

  it('says only part of the names was sent: a cut read, or more than one request holds', async () => {
    post.mockResolvedValue(answer())
    props.labelRead = { items: ['a'], truncated: true }
    await press()
    expect(textOf('variable-ai-notes')).toBe('dashboards.aiDraftView.namesCut')
    fakeUnmount()
    props = { ...base(), labelRead: { items: Array.from({ length: 101 }, (_, i) => `l${i}`), truncated: false } }
    await press()
    expect(textOf('variable-ai-notes')).toBe('dashboards.aiDraftView.namesCut')
  })

  it('counts the proposals left out, and keeps back a sentence that filled nothing', async () => {
    post.mockResolvedValue(answer({ say: 'I set it.', dropped: [{ id: 'draft_variable', reason: 'value_not_listed' }] }))
    await press()
    expect(textOf('variable-ai-notes')).toContain('dashboards.ai.dropped {"count":1}')
    expect(find('variable-ai-say')).toBeUndefined()
    expect(set).not.toHaveBeenCalled()
  })

  it('shows the sentence of an answer that proposes nothing and left nothing out', async () => {
    post.mockResolvedValue(answer({ say: 'No label fits.' }))
    await press()
    expect(textOf('variable-ai-say')).toBe('No label fits.')
    expect(find('variable-ai-notes')).toBeUndefined()
  })
})

describe('an answer that filled nothing, and names that came back empty', () => {
  it('says a cut answer put nothing in, not the model\'s sentence', async () => {
    post.mockResolvedValue(answer({ say: 'I filled the form with the 40 regions.', cut: true }))
    await press()
    expect(find('variable-ai-say')).toBeUndefined()
    expect(textOf('variable-ai-failure')).toBe('dashboards.aiDraftView.cutNothing')
  })

  it('says an answer with no sentence and no proposal, or of another shape, could not be read', async () => {
    for (const data of [answer({ say: '' }), { data: null }, { data: { say: 'x', actions: {} } }]) {
      fakeUnmount()
      props = base()
      post.mockResolvedValue(data)
      await press()
      expect(textOf('variable-ai-failure')).toBe('dashboards.aiDraftView.unreadable')
    }
  })

  it('shows only what was kept when the person changed every field meanwhile', async () => {
    let release: (v: unknown) => void = () => undefined
    post.mockReturnValue(new Promise((r) => { release = r }))
    await press()
    props = { ...props, form: { ...props.form, kind: 'custom', name: 'mine', options: 'z' } }
    draw()
    release(answer({ say: 'I set it.', actions: [{ id: 'draft_variable', args: { kind: 'custom', name: 'env', values: ['a'] } }] }))
    await new Promise((r) => setTimeout(r, 0))
    expect(find('variable-ai-say')).toBeUndefined()
    expect(find('variable-ai-done')).toBeUndefined()
    expect(textOf('variable-ai-failure')).toContain('dashboards.ai.cells.draftKept')
    expect(set).not.toHaveBeenCalled()
  })

  it('says no names were sent when the reads answered none without failing', async () => {
    post.mockResolvedValue(answer())
    props.labelRead = { items: [], truncated: false }
    props.metricRead = { items: [], truncated: false }
    await press()
    expect(textOf('variable-ai-notes')).toContain('dashboards.aiDraftView.labelsUnread')
    expect(textOf('variable-ai-notes')).toContain('dashboards.aiDraftView.metricsUnread')
    expect(textOf('variable-ai-notes')).toContain('dashboards.aiDraftView.gaveNone')
  })
})

describe('what a press sends of the screen', () => {
  it('is whose name a word is, and how each list was read', async () => {
    post.mockResolvedValue(answer())
    props.labelRead = { items: ['namespace'], truncated: true }
    props.metricRead = { items: [], truncated: false, missing: true }
    ;(find('variable-ai-text')!.props.onChange as (e: unknown) => void)({ target: { value: 'the namespaces of Blue, not Green' } })
    ;(find('variable-ai-draft')!.props.onClick as () => void)()
    draw()
    await new Promise((r) => setTimeout(r, 0))
    expect(post.mock.calls[0][1].facts).toEqual({
      clusters_named: [{ name: 'Blue', is: 'this' }, { name: 'Green', is: 'other' }],
      lists: [{ of: 'labels', state: 'ok', cut: true }, { of: 'metrics', state: 'none' }],
    })
  })
})

describe('an answer that only says what it will do', () => {
  it('says nothing was filled and asks the AI once more only when the person presses', async () => {
    post.mockResolvedValue(answer({ say: 'I will make that variable.' }))
    await press()
    expect(textOf('variable-ai-say')).toBe('I will make that variable.')
    expect(textOf('variable-ai-nothing')).toContain('dashboards.ai.cells.draftNothing')
    expect(post).toHaveBeenCalledTimes(1)
    ;(find('variable-ai-again')!.props.onClick as () => void)()
    draw()
    await new Promise((r) => setTimeout(r, 0))
    expect(post).toHaveBeenCalledTimes(2)
  })

  it('offers it after an empty answer too, and not after a draft that was put in', async () => {
    post.mockResolvedValue(answer({ say: '' }))
    await press()
    expect(find('variable-ai-again')).toBeDefined()
    fakeUnmount()
    props = base()
    post.mockResolvedValue(answer({ actions: [{ id: 'draft_variable', args: { kind: 'custom', name: 'env', values: ['a'] } }] }))
    await press()
    expect(find('variable-ai-nothing')).toBeUndefined()
  })

  it('offers it after an answer that could not be read or a draft that was refused, and takes it down on the next press', async () => {
    for (const bad of [{ invalid: true }, { actions: [{ id: 'draft_variable', args: { kind: 'nope', name: 'env' } }] }]) {
      fakeUnmount()
      props = base()
      post.mockResolvedValue(answer(bad))
      await press()
      expect(find('variable-ai-again')).toBeDefined()
      post.mockReturnValue(new Promise(() => {}))
      ;(find('variable-ai-again')!.props.onClick as () => void)()
      draw()
      expect(find('variable-ai-nothing')).toBeUndefined()
    }
  })
})
