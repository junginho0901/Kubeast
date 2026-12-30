import { describe, expect, it } from 'vitest'

import {
  applyCredentialCommand, applyRbacCommand, contextWord, credentialCommands, eksAccessEntryCommand, NO_CONTEXT, panelView,
  shellWord, tabView, UNAVAILABLE_FALLBACK,
} from './rbacPanel'

// What the "Prepare the cluster" panel shows: the text the chart rendered, the commands that apply it and the access entry
// an EKS kubeconfig needs beside it.

describe('the commands of the panel', () => {
  it('apply the RBAC file to the named context, with a placeholder while none is typed', () => {
    expect(applyRbacCommand('prod-seoul')).toBe('kubectl --context prod-seoul apply -f kubeast-rbac.yaml')
    expect(applyRbacCommand('  ')).toBe(`kubectl --context ${NO_CONTEXT} apply -f kubeast-rbac.yaml`)
    expect(applyCredentialCommand('prod-seoul')).toBe('kubectl --context prod-seoul apply -f kubeast-credential.yaml')
  })

  it('quote a context the shell would read', () => {
    expect(contextWord('arn:aws:eks:ap-northeast-2:111122223333:cluster/prod')).toBe('arn:aws:eks:ap-northeast-2:111122223333:cluster/prod')
    expect(contextWord('a b; rm x')).toBe(`'a b; rm x'`)
    expect(shellWord(`it's`)).toBe(`'it'\\''s'`)
    expect(shellWord('')).toBe("''")
  })

  it('make the kubeconfig from the context\'s server and CA and the token the cluster filled in, into a file', () => {
    const text = credentialCommands('prod-seoul')
    expect(text).toContain('config view --raw --minify --flatten')
    expect(text).toContain(`-o go-template='{{.data.token|base64decode}}'`)
    expect(text).toContain('-n kube-system get secret kubeast-token')
    expect(text).toContain('> kubeast-kubeconfig.yaml')
    expect(text.split('\n')[0]).toBe('umask 077')
    expect(text).not.toContain('echo $TOKEN')
  })

  it('write no kubeconfig while the token is not filled in', () => {
    const lines = credentialCommands('prod-seoul').split('\n')
    const test = lines.findIndex((l) => l.startsWith('if TOKEN=$(') && l.endsWith('&& [ -n "$TOKEN" ]; then'))
    const write = lines.findIndex((l) => l.includes('> kubeast-kubeconfig.yaml'))
    expect(test).toBeGreaterThan(-1)
    expect(write).toBe(test + 1)
    expect(lines[write + 1]).toMatch(/^else echo .*>&2; fi$/)
  })
})

describe('the access entry of an EKS cluster', () => {
  it('names the cluster and role the kubeconfig names, as one pair with the RBAC', () => {
    expect(eksAccessEntryCommand({ eks_cluster: 'prod', eks_role_arn: 'arn:aws:iam::111122223333:role/kubeast' }))
      .toBe('aws eks create-access-entry --cluster-name prod --principal-arn arn:aws:iam::111122223333:role/kubeast --kubernetes-groups kubeast:impersonator')
  })

  it('is nothing for any other kubeconfig, or when one of the two is missing', () => {
    expect(eksAccessEntryCommand(null)).toBeNull()
    expect(eksAccessEntryCommand({})).toBeNull()
    expect(eksAccessEntryCommand({ eks_cluster: 'prod' })).toBeNull()
    expect(eksAccessEntryCommand({ eks_role_arn: 'arn:aws:iam::1:role/x' })).toBeNull()
  })

  it('quotes a name the shell would read', () => {
    expect(eksAccessEntryCommand({ eks_cluster: 'a;b', eks_role_arn: 'r' })).toContain(`--cluster-name 'a;b'`)
  })
})

describe('the panel\'s view of the answer', () => {
  const ready = { available: true, rbac: 'kind: ClusterRole', credential: 'kind: ServiceAccount', chart_version: '0.9.0' }

  it('is the two texts, each with its file and its commands', () => {
    const v = panelView(ready)
    expect(v.kind).toBe('ready')
    if (v.kind !== 'ready') return
    expect(tabView(v, 'rbac', 'c1')).toEqual({ file: 'kubeast-rbac.yaml', text: 'kind: ClusterRole', commands: ['kubectl --context c1 apply -f kubeast-rbac.yaml'] })
    const cred = tabView(v, 'credential', 'c1')
    expect(cred.file).toBe('kubeast-credential.yaml')
    expect(cred.text).toBe('kind: ServiceAccount')
    expect(cred.commands).toHaveLength(2)
    expect(v.chartVersion).toBe('0.9.0')
  })

  it('says the reason the server gave when it has no text (Docker Compose)', () => {
    const reason = 'Rendered by the Helm chart. With Docker Compose run scripts/render-target-rbac.sh -f values.yaml'
    expect(panelView({ available: false, reason })).toEqual({ kind: 'unavailable', reason })
    expect(panelView({ available: false })).toEqual({ kind: 'unavailable', reason: UNAVAILABLE_FALLBACK })
  })

  it('is unavailable, never an empty file, for an answer that claims text it does not hold', () => {
    expect(panelView({ available: true, rbac: '', credential: 'x' }).kind).toBe('unavailable')
    expect(panelView({ available: true, rbac: 'x' }).kind).toBe('unavailable')
    expect(panelView(undefined).kind).toBe('unavailable')
  })
})
