import { describe, expect, it } from 'vitest'
import { readYamlFile, YAML_FILE_MAX } from './yamlFile'

const file = (name: string, bytes: Uint8Array | number[], size?: number) => {
  const data = Uint8Array.from(bytes)
  return { name, size: size ?? data.length, arrayBuffer: async () => data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer }
}
const text = (s: string) => Array.from(new TextEncoder().encode(s))

describe('a file given to the create window', () => {
  it('takes a .yaml, .yml or .json file of UTF-8 text, whatever the case of its name', async () => {
    for (const name of ['a.yaml', 'a.YML', 'a.json']) {
      expect(await readYamlFile(file(name, text('kind: ConfigMap\n# 한글\n')))).toEqual({ text: 'kind: ConfigMap\n# 한글\n' })
    }
  })

  it('drops the byte order mark a Windows editor writes', async () => {
    expect(await readYamlFile(file('a.yaml', [0xef, 0xbb, 0xbf, ...text('kind: Pod')]))).toEqual({ text: 'kind: Pod' })
  })

  it('refuses another ending, a file over the limit, bytes that are not UTF-8 and a NUL', async () => {
    expect((await readYamlFile(file('a.txt', text('kind: Pod')))).problem).toBe('kind')
    expect((await readYamlFile(file('a.yaml', text('kind: Pod'), YAML_FILE_MAX + 1))).problem).toBe('tooBig')
    expect((await readYamlFile(file('a.yaml', new Uint8Array(YAML_FILE_MAX + 1).fill(97), 10))).problem).toBe('tooBig')
    expect((await readYamlFile(file('a.yaml', [0xff, 0xfe, 0x41]))).problem).toBe('notText')
    expect((await readYamlFile(file('a.yaml', [...text('kind'), 0, ...text('Pod')]))).problem).toBe('notText')
  })

  it('says a file the browser cannot read (a folder dropped) is unreadable, where it said nothing', async () => {
    const unreadable = { name: 'a.yaml', size: 4, arrayBuffer: async (): Promise<ArrayBuffer> => { throw new DOMException('not readable', 'NotReadableError') } }
    expect(await readYamlFile(unreadable)).toEqual({ problem: 'unreadable' })
  })

  it('takes a file of exactly the limit', async () => {
    const out = await readYamlFile(file('a.yaml', new Uint8Array(YAML_FILE_MAX).fill(97)))
    expect(out.text?.length).toBe(YAML_FILE_MAX)
  })
})
