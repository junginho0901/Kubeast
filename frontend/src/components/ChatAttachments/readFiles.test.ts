import { describe, expect, it } from 'vitest'
import type { AttachmentLimits } from '@/services/api/types'
import { base64Of, fitWithin, kindOf, outputType, readFiles, textOf, type Shrunk } from './readFiles'
import { formatBytes } from './format'

const LIMITS: AttachmentLimits = {
  maxImages: 2, maxImageMB: 1, imageMaxEdge: 2576, maxTextFiles: 1, maxTextFileMB: 1, maxTextChars: 200000,
  maxRequestMB: 25, resendTurns: 0,
}
const MIB = 1024 * 1024

function file(name: string, type: string, bytes: Uint8Array<ArrayBuffer> | string): File {
  return new File([typeof bytes === 'string' ? new TextEncoder().encode(bytes) : bytes], name, { type })
}

// stands for the canvas: what the browser would write, here the same bytes and type
async function asIs(f: File): Promise<Shrunk> {
  return { bytes: new Uint8Array(await f.arrayBuffer()), type: f.type === 'image/gif' ? 'image/png' : f.type }
}

describe('shrinking an image in the browser', () => {
  it('fits the long side to the edge and keeps the shape; a smaller one stays', () => {
    expect(fitWithin(5152, 2898, 2576)).toEqual({ width: 2576, height: 1449, scaled: true })
    expect(fitWithin(1000, 4000, 2576)).toEqual({ width: 644, height: 2576, scaled: true })
    expect(fitWithin(2576, 100, 2576)).toEqual({ width: 2576, height: 100, scaled: false })
    expect(fitWithin(150, 120, 2576)).toEqual({ width: 150, height: 120, scaled: false })
  })

  it('keeps a screenshot PNG and a photo JPEG, and draws a GIF as its first frame in PNG', () => {
    expect(outputType('image/png', false)).toBe('keep')
    expect(outputType('image/jpeg', false)).toBe('keep')
    expect(outputType('image/png', true)).toBe('image/png')
    expect(outputType('image/jpeg', true)).toBe('image/jpeg')
    expect(outputType('image/webp', true)).toBe('image/webp')
    expect(outputType('image/gif', false)).toBe('image/png')
  })
})

describe('which files are taken', () => {
  it('images by their type, text files by their name', () => {
    expect(kindOf({ name: 'x.png', type: 'image/png' })).toBe('image')
    expect(kindOf({ name: 'x', type: 'image/webp' })).toBe('image')
    expect(kindOf({ name: 'x.bmp', type: 'image/bmp' })).toBeNull()
    for (const n of ['a.log', 'a.TXT', 'a.yaml', 'a.yml', 'a.json', 'a.csv', 'a.md']) expect(kindOf({ name: n, type: '' })).toBe('text')
    for (const n of ['a.pdf', 'a.docx', 'a.xlsx', 'a.zip', 'a']) expect(kindOf({ name: n, type: 'application/octet-stream' })).toBeNull()
  })

  it('a text file is UTF-8 without NUL, its lines counted', () => {
    expect(textOf(new TextEncoder().encode('a\nb\n'))).toEqual({ text: 'a\nb\n', lines: 2 })
    expect(textOf(new TextEncoder().encode('﻿a\nb'))).toEqual({ text: 'a\nb', lines: 2 })
    expect(textOf(new Uint8Array([0xff, 0xfe, 0x41]))).toBeNull()
    expect(textOf(new TextEncoder().encode('a\u0000b'))).toBeNull()
  })

  it('reads them in order and says why the others were not taken', async () => {
    const png = file('shot.png', 'image/png', new Uint8Array([0x89, 0x50, 0x4e, 0x47]))
    const { added, refused } = await readFiles([
      png,
      file('big.png', 'image/png', new Uint8Array(MIB + 1)),
      file('app.log', 'text/plain', 'one\ntwo\n'),
      file('more.log', 'text/plain', 'x'),
      file('notes.pdf', 'application/pdf', 'x'),
      file('bad.txt', 'text/plain', new Uint8Array([0xff, 0xfe])),
      file('two.png', 'image/png', new Uint8Array([1])),
      file('three.png', 'image/png', new Uint8Array([2])),
    ], LIMITS, [], asIs)
    expect(added.map((a) => [a.kind, a.name, a.bytes, a.lines])).toEqual([
      ['image', 'shot.png', 4, undefined], ['text', 'app.log', 8, 2], ['image', 'two.png', 1, undefined],
    ])
    expect(added[0].data).toBe(base64Of(new Uint8Array([0x89, 0x50, 0x4e, 0x47])))
    expect(refused).toEqual([
      { name: 'big.png', reason: 'imageTooLarge', values: { mb: 1 } },
      { name: 'more.log', reason: 'tooManyFiles', values: { count: 1 } },
      { name: 'notes.pdf', reason: 'type' },
      { name: 'bad.txt', reason: 'tooManyFiles', values: { count: 1 } },
      { name: 'three.png', reason: 'tooManyImages', values: { count: 2 } },
    ])
  })

  it('a file past what the request may take in all is refused', async () => {
    const { added, refused } = await readFiles(
      [file('a.log', 'text/plain', 'x'.repeat(700 * 1024)), file('b.log', 'text/plain', 'y')],
      { ...LIMITS, maxTextFiles: 5, maxRequestMB: 1 }, [], asIs,
    )
    expect(added.map((a) => a.name)).toEqual(['b.log'])
    expect(refused).toEqual([{ name: 'a.log', reason: 'request', values: { mb: 1 } }])
  })

  it('an image the browser cannot read is refused with why', async () => {
    const { added, refused } = await readFiles([file('x.png', 'image/png', 'x')], LIMITS, [], async () => {
      throw new Error('decode')
    })
    expect(added).toEqual([])
    expect(refused).toEqual([{ name: 'x.png', reason: 'unreadable' }])
  })

  it('a size reads as the server writes it on its line', () => {
    expect([formatBytes(900), formatBytes(312 * 1024), formatBytes(1.4 * MIB)]).toEqual(['900 B', '312 KB', '1.4 MB'])
  })
})
