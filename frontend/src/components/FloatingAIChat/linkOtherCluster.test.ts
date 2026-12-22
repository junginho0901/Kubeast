import { createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

// An object link in a chat answer opens the drawer on the selected cluster. One about another
// cluster, or about one that is not known, is text that says so, not a way to the selected cluster's object of that name.
// A conversation goes on across a switch, so the cluster is the answer's (its calls'), never the conversation's.

const state = vi.hoisted(() => ({ selected: 'b' }))

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, o?: { cluster?: string }) => `${key}:${o?.cluster ?? ''}` }) }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: state.selected }) }))
vi.mock('../ResourceDetailContext', () => ({ useResourceDetail: () => ({ open: () => {} }) }))

import { answerCluster } from '@/contexts/ChatAnswerClusterContext'
import { MessageList } from './MessageList'

const LINK = '[api-0](kubest://pod?ns=web&name=api-0)'
const ANCHOR = '<a href="kubest://pod?ns=web&amp;name=api-0"'
const ran = (cluster: string) => ({ function: 'k8s_get_resources', access: { cluster } })
const answer = (toolCalls: unknown[] | undefined) => createElement(MessageList, { messages: [{ role: 'assistant', content: LINK, toolCalls }] })

const draw = (toolCalls: unknown[] | undefined, selected: string) => {
  state.selected = selected
  return renderToStaticMarkup(answer(toolCalls))
}

// with the person's cluster list as read (undefined: not read)
const listed = (ids: string[] | undefined, toolCalls: unknown[] | undefined, selected: string) => {
  const queries = new QueryClient()
  if (ids) queries.setQueryData(['clusters-accessible'], ids.map((id) => ({ id, display_name: id.toUpperCase() })))
  state.selected = selected
  return renderToStaticMarkup(createElement(QueryClientProvider, { client: queries }, answer(toolCalls)))
}

describe('an object link in an answer and the cluster the answer ran on', () => {
  it('is a link after a switch for an answer that ran on the selected cluster', () => {
    expect(draw([ran('b')], 'b')).toContain(ANCHOR)
  })

  it.each([['a', 'b'], ['b', 'a']])('is text naming %s when %s is selected', (answered, selected) => {
    const html = draw([ran(answered)], selected)
    expect(html).not.toContain(ANCHOR)
    expect(html).toContain('data-testid="link-other-cluster"')
    expect(html).toContain(`common.linkOtherCluster:${answered}`)
  })

  it.each([[undefined], [[]], [[{ function: 'x' }]], [[ran('a'), ran('b')]]])('is text that says the cluster is not known for calls %j', (calls) => {
    const html = draw(calls, 'b')
    expect(html).not.toContain(ANCHOR)
    expect(html).toContain('common.linkClusterUnknown:')
  })

  it('is text while no cluster is selected, and names the cluster as the picker does', () => {
    expect(draw([ran('a')], '')).not.toContain(ANCHOR)
    expect(listed(['a', 'b'], [ran('a')], 'b')).toContain('common.linkOtherCluster:A')
  })

  it('stays a link for a cluster not known when the person has one cluster', () => {
    expect(listed(['b'], undefined, 'b')).toContain(ANCHOR)
    expect(listed(['b'], [ran('a')], 'b')).not.toContain(ANCHOR)
  })

  it('is text for a cluster not known with two clusters, or while the list is not read', () => {
    for (const ids of [['a', 'b'], undefined]) {
      const html = listed(ids, undefined, 'b')
      expect(html).not.toContain(ANCHOR)
      expect(html).toContain('common.linkClusterUnknown:')
    }
  })

  it('takes the one cluster the calls name, the ones that name none aside', () => {
    expect(answerCluster([ran('b'), { function: 'x' }, ran('b'), null])).toBe('b')
    expect(answerCluster([ran('a'), ran('b')])).toBeNull()
    expect(answerCluster(undefined)).toBeNull()
  })
})

// each answer of both chats is under its own cluster
describe('who says where a link was written', () => {
  it.each([
    ['components/FloatingAIChat/MessageList.tsx', '<ChatAnswerClusterContext.Provider value={answerCluster(toolCalls)}>'],
    ['pages/ai-chat/MessageBubble.tsx', '<ChatAnswerClusterContext.Provider value={answerCluster(message.toolCalls)}>'],
  ])('%s', async (file, line) => {
    const { readFileSync } = await import('node:fs')
    expect(readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8')).toContain(line)
  })
})
