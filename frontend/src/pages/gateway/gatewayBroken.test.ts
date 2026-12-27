import { describe, expect, it } from 'vitest'
import { conditionStatus, statusBroken } from '@/components/resource-detail/gatewayDetail'
import { normalizeWatchGRPCRouteObject } from './grpcroutes/grpcRouteWatchNormalize'
import { normalizeWatchHTTPRouteObject } from './httproutes/httpRouteWatchNormalize'
import { normalizeWatchGatewayObject } from './gateways/gatewayWatchNormalize'

// The same cases as gatewayrow's broken_test.go: the list and a live update say the same.
const cond = (type: string, status: string) => ({ type, status })
const ok = [cond('Accepted', 'True'), cond('ResolvedRefs', 'True')]
const route = (...parents: unknown[][]) => ({ metadata: { name: 'web', namespace: 'shop' }, status: { parents: parents.map((conditions) => ({ conditions })) } })

describe('a condition that does not hold is shown', () => {
  it.each([normalizeWatchHTTPRouteObject, normalizeWatchGRPCRouteObject])('of a route', (normalize) => {
    expect(normalize(route(ok))).toMatchObject({ status: 'Accepted', accepted: true, resolved_refs: true })
    expect(normalize(route([cond('Accepted', 'True'), cond('ResolvedRefs', 'False')]))).toMatchObject({ status: 'ResolvedRefs(False)', accepted: true, resolved_refs: false })
    const refused = normalize(route(ok, [cond('Accepted', 'False'), cond('ResolvedRefs', 'True')]))
    expect(refused).toMatchObject({ status: 'Accepted(False)', accepted: false, resolved_refs: true })
    expect(conditionStatus(refused.conditions, 'Accepted')).toBe('False')
    // Accepted=True beside PartiallyInvalid=True: some rules were dropped
    expect(normalize(route(ok, [cond('Accepted', 'True'), cond('PartiallyInvalid', 'True')]))).toMatchObject({ status: 'PartiallyInvalid', accepted: true })
    expect(statusBroken('PartiallyInvalid')).toBe(true) // a problem row for the list and the chat
    expect(statusBroken('Unknown')).toBe(false)
    // the controller has not decided yet
    expect(normalize(route([cond('Accepted', 'Unknown'), cond('ResolvedRefs', 'True')]))).toMatchObject({ status: 'Unknown', accepted: false })
  })

  it('of a gateway', () => {
    const gateway = { metadata: { name: 'gw', namespace: 'shop' }, status: { conditions: [cond('Accepted', 'True'), cond('Programmed', 'False')] } }
    expect(normalizeWatchGatewayObject(gateway).status).toBe('Programmed(False)')
  })
})
