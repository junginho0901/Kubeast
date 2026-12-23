import { describe, expect, it } from 'vitest'

import { resolveRouteMeta } from '@/utils/aiContext/routeMatcher'
import { gitopsToolOf } from './gitopsTools'

describe('the GitOps page', () => {
  it('names its tool from the address, Argo CD for any other', () => {
    expect(gitopsToolOf('/gitops/argocd').id).toBe('argocd')
    expect(gitopsToolOf('/gitops/flux').id).toBe('flux')
    expect(gitopsToolOf('/gitops/rollouts/').id).toBe('rollouts')
    expect(gitopsToolOf('/gitops/other').id).toBe('argocd')
  })

  it('is a page of its own to the floating chat, titled by its menu entry', () => {
    for (const [path, key] of [['/gitops/argocd', 'nav.argocd'], ['/gitops/flux', 'nav.flux'], ['/gitops/rollouts', 'nav.rollouts']]) {
      expect(resolveRouteMeta(path)).toMatchObject({ pageType: 'gitops', titleKey: key })
    }
    expect(resolveRouteMeta('/app-map')).toMatchObject({ pageType: 'app-map', titleKey: 'nav.appMap' })
  })
})
