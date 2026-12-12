import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { describeField, type DocsSource, type DocsIndex, type TypeDoc } from './resolve'
import { placeOf } from './yamlPath'
// @ts-expect-error the generator is a plain script with no types
import { build } from '../../../scripts/field-docs.mjs'

const dir = join(__dirname, '..', '..', '..', 'public', 'field-docs')
const file = <T,>(name: string): T | null => {
  try {
    return JSON.parse(readFileSync(join(dir, name), 'utf8')) as T
  } catch {
    return null
  }
}
// the generated files as the console fetches them
const generated: DocsSource = { index: async () => file<DocsIndex>('index.json'), pkg: async (n) => file<Record<string, TypeDoc>>(`${n}.json`) }
const none: DocsSource = { index: async () => null, pkg: async () => null }

describe('the generated field descriptions', () => {
  it('name the Kubernetes version and the built-in kinds', async () => {
    const index = (await generated.index())!
    expect(index.version).toBe('1.37')
    expect(index.kinds['apps/v1/Deployment']).toBe('io.k8s.api.apps.v1.Deployment')
    expect(index.kinds['v1/Pod']).toBe('io.k8s.api.core.v1.Pod')
    expect(Object.keys(index.kinds).length).toBeGreaterThan(200)
  })
  it('hold the fields of a kind, through the types they refer to', async () => {
    expect((await describeField(generated, 'v1', 'Pod', ['spec', 'restartPolicy']))?.text).toMatch(/Restart policy for all containers/)
    expect((await describeField(generated, 'apps/v1', 'Deployment', ['spec', 'template', 'spec', 'containers', 'image']))?.text).toMatch(/image/i)
    expect((await describeField(generated, 'apps/v1', 'Deployment', ['metadata', 'name']))?.text).toBeTruthy()
    expect((await describeField(generated, 'apps/v1', 'Deployment', ['spec', 'replicas']))?.version).toBe('1.37')
  })
  it('come from the 1.37 API: fields added since 1.22 are held, removed ones are not', async () => {
    expect((await describeField(generated, 'v1', 'Service', ['spec', 'internalTrafficPolicy']))?.text).toBeTruthy()
    expect((await describeField(generated, 'v1', 'Pod', ['spec', 'hostUsers']))?.text).toBeTruthy()
    expect(await describeField(generated, 'v1', 'Service', ['spec', 'topologyKeys'])).toBeNull()
  })
  it('are written from the upstream packages only, not from a custom resource of the cluster read, a *.k8s.io group included', () => {
    const def = { description: 'd', properties: { spec: { description: 's' } }, 'x-kubernetes-group-version-kind': [{ group: 'gateway.networking.k8s.io', version: 'v1', kind: 'Gateway' }] }
    const { index, packages } = build({ definitions: { 'io.k8s.api.core.v1.Pod': { description: 'p' }, 'io.k8s.networking.gateway.v1.Gateway': def, 'io.kubeast.ai.v1alpha1.ModelConfig': def } }, '1.37')
    expect([...packages.keys()]).toEqual(['io.k8s.api.core.v1'])
    expect(Object.keys(index.kinds)).not.toContain('gateway.networking.k8s.io/v1/Gateway')
  })
  it('say what the kind is for an empty path', async () => {
    expect((await describeField(generated, 'v1', 'Service', []))?.text).toMatch(/Service is a named abstraction/)
  })
  it('give nothing for a field, a kind or a version they do not hold', async () => {
    expect(await describeField(generated, 'v1', 'Pod', ['spec', 'noSuchField'])).toBeNull()
    expect(await describeField(generated, 'example.com/v1', 'Widget', ['spec'])).toBeNull()
    expect(await describeField(generated, 'v1', 'Pod', ['metadata', 'labels', 'app'])).toBeNull()
  })
  it('stay small: the largest file is under a megabyte', () => {
    for (const n of ['io.k8s.api.core.v1.json', 'io.k8s.api.apps.v1.json']) expect(readFileSync(join(dir, n)).length).toBeLessThan(1_000_000)
  })
})

describe('with no descriptions to read', () => {
  it('describeField answers null', async () => {
    expect(await describeField(none, 'v1', 'Pod', ['spec'])).toBeNull()
  })
})

const yaml = `apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
  labels:
    app: web
spec:
  replicas: 2
  template:
    spec:
      containers:
        - name: web
          image: nginx
          ports:
            - containerPort: 80
---
apiVersion: v1
kind: Service
spec:
  type: ClusterIP
`

describe('placeOf', () => {
  const at = (line: number) => placeOf(yaml, line)
  it('finds the kind and the keys to a line', () => {
    expect(at(8)).toMatchObject({ apiVersion: 'apps/v1', kind: 'Deployment', path: ['spec', 'replicas'] })
    expect(at(4)).toMatchObject({ path: ['metadata', 'name'] })
    expect(at(1)).toMatchObject({ path: ['apiVersion'] })
  })
  it('walks through list items without adding a key for them', () => {
    expect(at(13)?.path).toEqual(['spec', 'template', 'spec', 'containers', 'image'])
    expect(at(12)?.path).toEqual(['spec', 'template', 'spec', 'containers', 'name'])
    expect(at(15)?.path).toEqual(['spec', 'template', 'spec', 'containers', 'ports', 'containerPort'])
  })
  it('reads each document of a stream by its own kind', () => {
    expect(placeOf(yaml, 20)).toMatchObject({ apiVersion: 'v1', kind: 'Service', path: ['spec', 'type'] })
  })
  it('names the columns of the key', () => {
    expect(at(8)).toMatchObject({ keyFrom: 3, keyTo: 11 })
  })
  it('gives null for a line with no key, a comment or no kind', () => {
    expect(placeOf('# spec: x\nkind: Pod', 1)).toBeNull()
    expect(placeOf('spec:\n  a: 1', 2)).toBeNull()
    expect(placeOf(yaml, 99)).toBeNull()
  })
})
