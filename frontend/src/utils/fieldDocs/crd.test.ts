import { describe, expect, it, vi } from 'vitest'
import { cachedCrdSource, describeCrdField, describeInMap, docMapOf, schemaOf, type CrdSource } from './crd'

const crd = {
  spec: {
    versions: [
      { name: 'v1beta1', schema: { openAPIV3Schema: { description: 'old' } } },
      {
        name: 'v1',
        schema: {
          openAPIV3Schema: {
            description: 'A widget.',
            properties: {
              spec: {
                description: 'What is wanted.',
                properties: {
                  size: { description: 'How big.' },
                  bare: { type: 'string' },
                  ports: { type: 'array', items: { properties: { port: { description: 'The port number.' } } } },
                  labels: { type: 'object', additionalProperties: { description: 'A label value.' } },
                },
              },
            },
          },
        },
      },
    ],
  },
}

const source = (obj: unknown, name: string | null = 'widgets.a.example.com'): CrdSource => ({
  nameOf: async () => name,
  docs: async (_n, v) => {
    const s = schemaOf(obj, v)
    return s ? docMapOf(s) : null
  },
})

const describeSchemaPath = (schema: Record<string, unknown>, path: string[]) => describeInMap(docMapOf(schema), path)

describe('describeSchemaPath', () => {
  const schema = schemaOf(crd, 'v1')!
  it('keeps at most the cap of fields, the first ones', () => {
    const properties = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`f${i}`, { description: `d${i}` }]))
    const map = docMapOf({ description: 'root', properties }, 10)
    expect(map.size).toBe(10)
    expect(describeInMap(map, [])).toBe('root')
    expect(describeInMap(map, ['f0'])).toBe('d0')
    expect(describeInMap(map, ['f49'])).toBeNull()
  })
  it('reads the kind, a field, a list item field and a map value', () => {
    expect(describeSchemaPath(schema, [])).toBe('A widget.')
    expect(describeSchemaPath(schema, ['spec', 'size'])).toBe('How big.')
    expect(describeSchemaPath(schema, ['spec', 'ports', 'port'])).toBe('The port number.')
    expect(describeSchemaPath(schema, ['spec', 'labels', 'app'])).toBe('A label value.')
  })
  it('gives nothing for a field with no text or no place', () => {
    expect(describeSchemaPath(schema, ['spec', 'bare'])).toBeNull()
    expect(describeSchemaPath(schema, ['spec', 'missing'])).toBeNull()
    expect(describeSchemaPath(schema, ['spec', 'size', 'deeper'])).toBeNull()
  })
  it('cuts a long text', () => {
    expect(describeSchemaPath({ description: 'x'.repeat(5000) }, [])?.length).toBe(2000)
  })
})

describe('schemaOf', () => {
  it('takes the named version only', () => {
    expect(schemaOf(crd, 'v1beta1')?.description).toBe('old')
    expect(schemaOf(crd, 'v2')).toBeNull()
    expect(schemaOf(null, 'v1')).toBeNull()
    expect(schemaOf({ spec: { versions: [{ name: 'v1' }] } }, 'v1')).toBeNull()
  })
})

describe('describeCrdField', () => {
  it('names the CRD the text comes from', async () => {
    expect(await describeCrdField(source(crd), 'a.example.com/v1', 'Widget', ['spec', 'size'])).toEqual({ text: 'How big.', crd: 'widgets.a.example.com' })
  })
  it('gives nothing when the CRD is unknown, unreadable or without the field', async () => {
    expect(await describeCrdField(source(crd, null), 'a.example.com/v1', 'Widget', ['spec', 'size'])).toBeNull()
    expect(await describeCrdField(source(null), 'a.example.com/v1', 'Widget', ['spec', 'size'])).toBeNull()
    expect(await describeCrdField(source(crd), 'a.example.com/v1', 'Widget', ['spec', 'bare'])).toBeNull()
    expect(await describeCrdField(source(crd), 'v1', 'Widget', ['spec'])).toBeNull()
  })
  it('uses a given CRD name without looking the kind up', async () => {
    const src = { nameOf: vi.fn(async () => null), docs: vi.fn(async (_n: string, v: string) => docMapOf(schemaOf(crd, v)!)) }
    expect((await describeCrdField(src, 'a.example.com/v1', 'Widget', ['spec', 'size'], 'w.a'))?.crd).toBe('w.a')
    expect(src.nameOf).not.toHaveBeenCalled()
  })
})

describe('cachedCrdSource', () => {
  it('reads each list and object once and asks again after a failure', async () => {
    const list = vi.fn(async () => [{ name: 'widgets.a.example.com', group: 'a.example.com', kind: 'Widget' }])
    const read = vi.fn().mockRejectedValueOnce(new Error('403')).mockResolvedValue(crd)
    const s = cachedCrdSource(list, read)
    expect(await s.nameOf('a.example.com', 'Widget')).toBe('widgets.a.example.com')
    expect(await s.nameOf('a.example.com', 'Other')).toBeNull()
    expect(list).toHaveBeenCalledTimes(1)
    expect(await s.docs('w', 'v1')).toBeNull()
    const kept = await s.docs('w', 'v1')
    expect(describeInMap(kept!, ['spec', 'size'])).toBe('How big.')
    expect(await s.docs('w', 'v1')).toBe(kept)
    expect(read).toHaveBeenCalledTimes(2)
    // the object itself is not kept: the map holds strings only
    expect([...kept!.values()].every((v) => typeof v === 'string')).toBe(true)
  })
})
