import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { tagsOf, TABLES } from '@/testing/sourceTags'

// A drawer's table fits the drawer: its narrowest width is no wider than a section's box at the drawer's widest, so
// no column and no header ("Last transition" of the Conditions table) sits past the box's edge behind a scroll that
// a trackpad's hidden scrollbar does not show. The box is the drawer less its border and padding (p-5), less a
// classic scrollbar (17 px, Chrome on Windows). InfoSection has a top divider and no horizontal inset. The tables
// keep the 648 px limit from the inset sections; e2e drawer-tables-fit also holds tables inside nested cards.
const dir = fileURLToPath(new URL('.', import.meta.url))
const read = (file: string) => readFileSync(file, 'utf8')

const drawerWidth = () => {
  const src = read(join(dir, '../ResourceDetailDrawer.tsx'))
  const panel = read(join(dir, '../ui/PanelFrame.tsx')).match(/side: 'fixed inset-y-0 right-0 w-full max-w-\[(\d+)px\] side-panel/)
  expect(src).toMatch(/<PanelFrame\s+place="side"[\s\S]*?className="border-l\b/)
  const content = src.match(/<div className="p-(\d+) space-y-6 text-sm"[^>]*>/)
  expect(panel, 'the side frame: fixed, right, max-w-[Npx]').not.toBeNull()
  expect(content, 'the Info tab content: p-N').not.toBeNull()
  return { max: Number(panel![1]), padding: Number(content![1]) * 4 }
}

const sectionHorizontalInset = () => {
  const src = read(join(dir, 'DetailCommon.tsx'))
  const section = src.match(/export function InfoSection[\s\S]*?<div data-detail-section=""([^>]*)>/)
  expect(section, 'InfoSection: the section wrapper').not.toBeNull()
  expect(section![1], 'the line over the section and the space under it, no horizontal inset').toBe(' className="border-t border-stroke-neutral-muted pt-4"')
  return 0
}

const CLASSIC_SCROLLBAR = 17

function drawerSectionBox(): number {
  const { max, padding } = drawerWidth()
  return max - 1 - 2 * padding - sectionHorizontalInset() - CLASSIC_SCROLLBAR
}

const files: string[] = []
const walk = (d: string) => {
  for (const e of readdirSync(d, { withFileTypes: true })) {
    if (e.isDirectory()) walk(join(d, e.name))
    else if (/\.tsx$/.test(e.name)) files.push(join(d, e.name))
  }
}
walk(dir)

// every table with a width it keeps, as file:line and the width: a class of the element or of the Table part
// (min-w-[Npx]), or the part's minWidth; a variant's own (max-sm:min-w-…) is read apart
const widthsOf = (src: string) => tagsOf(src, TABLES).flatMap((t) => {
  const m = t.open.match(/(?<![:\w-])min-w-\[(\d+)px\]/) ?? t.open.match(/\sminWidth=(?:\{|"|\{["'])(\d+)(?:px)?["'}]/)
  return m ? [{ line: t.line, width: Number(m[1]) }] : []
})
const tableMinWidths = () => files.flatMap((f) => widthsOf(read(f)).map((t) => ({ at: `${relative(dir, f)}:${t.line}`, width: t.width })))

// a table's variant min-widths with the share of its first column, the name the drawer's reader goes by
const variantMinWidths = () => files.flatMap((f) => tagsOf(read(f), TABLES).flatMap((t) => [...t.open.matchAll(/([\w-]+):min-w-\[(\d+)px\]/g)].map((m) => ({
  at: `${relative(dir, f)}:${t.line}`,
  variant: m[1],
  width: Number(m[2]),
  share: Number(t.inner.match(/\bw(?:-\[|idth="|idth=\{")(\d+)%/)?.[1]) / 100,
}))))

describe('drawer tables', () => {
  it('a section without horizontal inset is 682 px across', () => {
    expect(drawerSectionBox()).toBe(682)
  })

  it('keep the 648 px width limit even without the section inset', () => {
    const box = Math.min(648, drawerSectionBox())
    const tables = tableMinWidths()
    expect(tables.length, 'the drawer tables were found').toBeGreaterThan(40)
    expect(tables.filter((t) => t.width > box).map((t) => `${t.at} min-w-[${t.width}px]`)).toEqual([])
  })

  it('reads the width of a table element and of the Table part', () => {
    expect(widthsOf('<table className="w-full min-w-[640px]"></table>\n<Table size="dense" minWidth={700}></Table>\n<Table minWidth="720px" />\n<Table className="min-w-[560px]" />\n<Table className="max-sm:min-w-[900px]" />').map((t) => t.width)).toEqual([640, 700, 720, 560])
  })

  // Under 640 px the drawer is the screen and its box scrolls whatever the table's width, so a table may be wider
  // there, to keep its name column readable (10rem). The limit above holds everywhere else.
  it('a wider table only under 640 px, with a name column of 10rem or more', () => {
    const wider = variantMinWidths()
    expect(wider.length, 'the variant widths were found').toBeGreaterThan(0)
    expect(wider.filter((t) => t.variant !== 'max-sm' || !(t.width * t.share >= 160))).toEqual([])
  })
})
