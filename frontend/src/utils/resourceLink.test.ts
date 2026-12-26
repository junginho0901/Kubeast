import { describe, expect, it } from 'vitest'

import { DRAWER_GROUPS } from '@/utils/drawerGroups'
import { buildResourceLink, parseResourceLink } from './resourceLink'

const read = (kind: string, apiVersion?: string) => parseResourceLink(buildResourceLink(kind, 'shop', 'web', apiVersion) ?? '')

describe('the kind of an object link', () => {
  it.each(Object.keys(DRAWER_GROUPS))('%s comes back as written', (kind) => {
    expect(read(kind)).toEqual({ kind, namespace: 'shop', name: 'web' })
  })

  it('is spelled from the lower case the model may write', () => {
    expect(parseResourceLink('kubest://statefulset?ns=shop&name=web')?.kind).toBe('StatefulSet')
    expect(parseResourceLink('kubest://horizontalpodautoscaler?ns=shop&name=web')?.kind).toBe('HorizontalPodAutoscaler')
  })

  it('keeps its case where no drawer of its own names it', () => {
    expect(read('VolumeSnapshotClass')?.kind).toBe('VolumeSnapshotClass')
  })

  it('carries a custom resource\'s Kind and apiVersion', () => {
    expect(read('NodePool', 'karpenter.sh/v1')).toEqual({ kind: 'NodePool', namespace: 'shop', name: 'web', apiVersion: 'karpenter.sh/v1' })
    // a Kind the console has too, of another group
    expect(read('Service', 'serving.knative.dev/v1')?.apiVersion).toBe('serving.knative.dev/v1')
  })

  it('is no link for a custom resource that cannot be named', () => {
    expect(buildResourceLink('CustomResource', 'shop', 'web')).toBeNull()
    expect(buildResourceLink('CustomResourceInstance', 'shop', 'web')).toBeNull()
    expect(buildResourceLink('NodePool', 'shop', 'web', 'undefined')).toBeNull()
    expect(parseResourceLink('kubest://customresource?ns=shop&name=web')).toBeNull()
    expect(parseResourceLink('kubest://nodepool?ns=shop&name=web&api=../x')).toBeNull()
  })
})
