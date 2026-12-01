import { describe, expect, it } from 'vitest'

import { RULE_TABLE_COLUMNS, ruleRowNote, ruleTableCells } from './ruleTable'
import { normalizeRules } from './useEffectivePermissions'

// A bound role's rules as the Effective permissions table draws them from the drawer's describe answer: column → cell.
const table = (rules: unknown) => normalizeRules(rules).map((r) => {
  const cells = ruleTableCells(r)
  return Object.fromEntries(RULE_TABLE_COLUMNS.map((column, i) => [column, cells[i]]))
})

describe('the Effective Permissions rule table', () => {
  it('shows the URLs of a rule that names only non-resource URLs', () => {
    expect(table([{ nonResourceURLs: ['/healthz', '/version'], verbs: ['get'] }])).toEqual([
      { 'API groups': '-', Resources: '-', 'Non-resource URLs': '/healthz, /version', Verbs: 'get', 'Resource names': '-' },
    ])
  })

  it('puts each rule of a role holding resource and URL rules in its own columns', () => {
    expect(table([
      { apiGroups: [''], resources: ['pods', 'pods/log'], verbs: ['get', 'list'] },
      { apiGroups: ['apps'], resources: ['deployments'], resourceNames: ['web'], verbs: ['patch'] },
      { nonResourceURLs: ['/metrics'], verbs: ['get'] },
    ])).toEqual([
      { 'API groups': '""', Resources: 'pods, pods/log', 'Non-resource URLs': '-', Verbs: 'get, list', 'Resource names': '-' },
      { 'API groups': 'apps', Resources: 'deployments', 'Non-resource URLs': '-', Verbs: 'patch', 'Resource names': 'web' },
      { 'API groups': '-', Resources: '-', 'Non-resource URLs': '/metrics', Verbs: 'get', 'Resource names': '-' },
    ])
  })

  // The API server refuses such a rule; the table still drops neither side of it.
  it('keeps both sides of a rule that names resources and URLs', () => {
    expect(table([{ apiGroups: [''], resources: ['nodes'], nonResourceURLs: ['/logs/*'], verbs: ['get'] }])).toEqual([
      { 'API groups': '""', Resources: 'nodes', 'Non-resource URLs': '/logs/*', Verbs: 'get', 'Resource names': '-' },
    ])
  })

  it('heads its columns as kubectl describe heads a PolicyRule, URLs after Resources, and fills every one', () => {
    expect(RULE_TABLE_COLUMNS).toEqual(['API groups', 'Resources', 'Non-resource URLs', 'Verbs', 'Resource names'])
    for (const r of normalizeRules([{ verbs: ['get'] }, { nonResourceURLs: ['/x'], verbs: ['get'] }])) {
      expect(ruleTableCells(r)).toHaveLength(RULE_TABLE_COLUMNS.length)
    }
  })
})

// The API server reads a RoleBinding only for a request in its namespace, and a URL has none (RBAC: "must be in a
// ClusterRole bound with a ClusterRoleBinding to be effective").
describe('the note under a rule of URLs', () => {
  const notes = (bindingKind: 'RoleBinding' | 'ClusterRoleBinding', rules: unknown) => normalizeRules(rules).map((r) => ruleRowNote(bindingKind, r))
  const rules = [
    { nonResourceURLs: ['/healthz', '/version'], verbs: ['get'] },
    { apiGroups: [''], resources: ['pods'], verbs: ['get'] },
  ]

  it('says a RoleBinding gives no URL, on the row of URLs only', () => {
    expect(notes('RoleBinding', rules)).toEqual(['Not in effect through a RoleBinding; URLs need a ClusterRoleBinding.', null])
  })

  it('says nothing under a ClusterRoleBinding, which gives the URLs', () => {
    expect(notes('ClusterRoleBinding', rules)).toEqual([null, null])
  })

  it('says nothing on a RoleBinding\'s rows without URLs', () => {
    expect(notes('RoleBinding', [{ apiGroups: ['apps'], resources: ['deployments'], resourceNames: ['web'], verbs: ['get'] }])).toEqual([null])
  })
})
