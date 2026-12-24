import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { groundFrom, MODE_GROUND, seeThrough } from './ground'
import { imageName } from './name'
import { pdfOfJpeg } from './pdf'
import { fitScale, isOutside, MAX_PIXELS, MAX_SIDE, svgDocument, withoutOutsideUrls, xmlText } from './png'

// The picture export: what it writes from a picture already drawn (PNG's size and cleanliness, the PDF's structure),
// that it adds no package, reads nothing from the server, and is reached only through its lazy door.

describe('fitScale', () => {
  it('keeps the wanted scale inside the limits and lowers it outside', () => {
    expect(fitScale(800, 600, 2)).toBe(2)
    expect(fitScale(800, 600, 0)).toBe(1)
    expect(fitScale(800, 600, Number.NaN)).toBe(1)
    const s = fitScale(6000, 6000, 2)
    expect(6000 * s * 6000 * s).toBeLessThanOrEqual(MAX_PIXELS + 1)
    expect(fitScale(20000, 100, 2) * 20000).toBeLessThanOrEqual(MAX_SIDE + 1e-6)
  })
  it('draws nothing for an element without size', () => {
    expect(fitScale(0, 100, 2)).toBe(0)
    expect(fitScale(100, -1, 2)).toBe(0)
  })
})

describe('svg document and outside addresses', () => {
  it('wraps the markup at the rounded-up size', () => {
    const svg = svgDocument('<div xmlns="http://www.w3.org/1999/xhtml">x</div>', 100.2, 50.5)
    expect(svg).toContain('width="101" height="51"')
    expect(svg).toContain('<foreignObject x="0" y="0" width="101" height="51"><div')
  })
  it('keeps data: and fragments, drops everything else', () => {
    expect(isOutside('data:image/png;base64,AAA')).toBe(false)
    expect(isOutside('#a')).toBe(false)
    expect(isOutside('')).toBe(false)
    expect(isOutside('https://x.example/a.png')).toBe(true)
    expect(isOutside('/relative.png')).toBe(true)
    expect(isOutside('  HTTP://x')).toBe(true)
    expect(withoutOutsideUrls('url(https://x/a.png)')).toBe('none')
    expect(withoutOutsideUrls('url("data:image/png;base64,AA") 1px')).toBe('url("data:image/png;base64,AA") 1px')
    expect(xmlText('a<b&"c">')).toBe('a&lt;b&amp;&quot;c&quot;&gt;')
  })
})

describe('ground colour follows the colour mode', () => {
  // what getComputedStyle gives, element first, then the parents up to <html> (index.css: :root background = --color-slate-900)
  const clear = 'rgba(0, 0, 0, 0)'
  it('default: the navy of <html>', () => {
    expect(groundFrom([clear, clear, 'rgb(13, 17, 25)'], undefined)).toBe('rgb(13, 17, 25)')
    expect(groundFrom([clear], 'default')).toBe('#0d1119')
  })
  it('dark: the grey of <html>', () => {
    expect(groundFrom([clear, 'rgb(20, 20, 20)'], 'dark')).toBe('rgb(20, 20, 20)')
    expect(groundFrom([clear], 'dark')).toBe('#141414')
  })
  it('hc: the black of <html>, and the mode own ground when none can be read', () => {
    expect(groundFrom([clear, 'rgb(0, 0, 0)'], 'hc')).toBe('rgb(0, 0, 0)')
    expect(groundFrom([clear], 'hc')).toBe('#000000')
    expect(MODE_GROUND.hc).toBe('#000000')
  })
  it('light: the off-white of <html>, and an element with its own ground keeps it', () => {
    expect(groundFrom([clear, 'rgb(245, 247, 248)'], 'light')).toBe('rgb(245, 247, 248)')
    expect(groundFrom(['rgb(1, 2, 3)', 'rgb(245, 247, 248)'], 'light')).toBe('rgb(1, 2, 3)')
    expect(groundFrom([], 'light')).toBe(MODE_GROUND.light)
  })
  it('knows what is see-through', () => {
    for (const c of ['', 'transparent', 'rgba(0, 0, 0, 0)', 'rgb(0 0 0 / 0)', 'rgb(0 0 0 / 0%)']) expect(seeThrough(c), c).toBe(true)
    for (const c of ['rgb(0, 0, 0)', 'rgba(0, 0, 0, 0.5)', 'oklch(12.9% 0.042 264.695)', '#fff']) expect(seeThrough(c), c).toBe(false)
  })
})

describe('imageName', () => {
  it('is the title as a slug with the time and the extension', () => {
    const at = new Date('2026-12-11T09:05:07Z')
    expect(imageName('Node CPU / Memory', 'png', at)).toBe('node-cpu-memory-20261211-090507.png')
    expect(imageName('  ', 'pdf', at)).toBe('dashboard-20261211-090507.pdf')
    expect(imageName('노드 현황', 'png', at)).toBe('노드-현황-20261211-090507.png')
  })
})

describe('pdfOfJpeg', () => {
  const jpeg = Uint8Array.from([0xff, 0xd8, 1, 2, 3, 4, 5, 0xff, 0xd9])
  const bytes = pdfOfJpeg(jpeg, 800, 400, 'Node (CPU) \\ 노드')
  const text = Buffer.from(bytes).toString('latin1')
  it('is one page the size of the picture, with the JPEG inside as it is', () => {
    expect(text.startsWith('%PDF-1.4')).toBe(true)
    expect(text.trimEnd().endsWith('%%EOF')).toBe(true)
    expect(text).toContain('/MediaBox [0 0 600 300]')
    expect(text).toContain('/Width 800 /Height 400')
    expect(text).toContain(`/Filter /DCTDecode /Length ${jpeg.length}`)
    expect(text).toContain('q 600 0 0 300 0 0 cm /Im0 Do Q')
    const at = text.indexOf('stream\n') + 7
    expect(Array.from(bytes.slice(at, at + jpeg.length))).toEqual(Array.from(jpeg))
  })
  it('has a cross reference table whose offsets point at their objects', () => {
    const start = Number(/startxref\n(\d+)\n/.exec(text)![1])
    expect(text.slice(start, start + 4)).toBe('xref')
    const rows = text.slice(start).split('\n').slice(3, 9)
    rows.forEach((row, i) => {
      const off = Number(row.slice(0, 10))
      expect(text.slice(off, off + `${i + 1} 0 obj`.length)).toBe(`${i + 1} 0 obj`)
    })
  })
  it('escapes the title and keeps it ASCII', () => {
    expect(text).toContain('/Title (Node \\(CPU\\) \\\\ ??)')
  })
})

describe('what the export is allowed to touch', () => {
  const dir = __dirname
  const files = readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
  const source = (f: string) => readFileSync(join(dir, f), 'utf8')
  it('reads nothing from the server and uses no network', () => {
    for (const f of files) {
      const s = source(f)
      expect(s, f).not.toMatch(/from '\.\.\/(api|queries|usePanelResult|panelRead)'|react-query|axios|fetch\(|XMLHttpRequest|sendBeacon/)
    }
  })
  it('adds no package', () => {
    const imports = files.flatMap((f) => [...source(f).matchAll(/from '([^']+)'/g)].map((m) => m[1]))
    expect(imports.filter((i) => !i.startsWith('.') && !i.startsWith('@/'))).toEqual([])
  })
  it('is loaded by the door only when a picture is asked for', () => {
    const door = source('index.ts')
    expect(door).not.toMatch(/^import\s[^(]*'\.\/(png|pdf)'/m)
    expect(door).toContain("import('./png')")
    expect(door).toContain("import('./pdf')")
  })
})
