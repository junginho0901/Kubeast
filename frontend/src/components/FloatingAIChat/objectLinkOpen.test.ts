import { createElement } from 'react'
import { describe, expect, it, vi } from 'vitest'

import { mount } from '@/testing/renderTest'
import { ResourceDetailContext } from '../ResourceDetailContext'
import { MarkdownLink } from './MarkdownLink'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('@/contexts/ChatAnswerClusterContext', () => ({ useChatAnswerCluster: () => undefined }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c1' }) }))
vi.mock('@/hooks/useKnownClusters', () => ({ useKnownClusters: () => [], clusterLabel: () => '' }))

describe("a click on a custom resource's link", () => {
  it('opens the object of its API version', async () => {
    const open = vi.fn()
    const mounted = await mount(createElement(ResourceDetailContext.Provider, { value: { target: null, open, close: () => {}, goBack: () => {}, canGoBack: false } },
      createElement(MarkdownLink, { href: 'kubest://service?ns=shop&name=web&api=serving.knative.dev%2Fv1&kind=Service' }, 'web')))
    await mounted.click(mounted.findAll((n) => !!mounted.props(n).onClick)[0])
    expect(open).toHaveBeenCalledWith({ kind: 'Service', name: 'web', namespace: 'shop', apiVersion: 'serving.knative.dev/v1' })
    await mounted.unmount()
  })
})
