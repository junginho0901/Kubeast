import type { Page } from '@playwright/test'

// The picture comparison of safety net (b), e2e/guard/screen-diff.spec.ts: two PNGs compared pixel by pixel in a browser
// page, with no new dependency. A pixel differs when a colour channel moved by more than TOLERANCE of 255. A browser
// also redraws an icon's edge a little differently from one load to the next (measured on one build against itself: up
// to 10 pixels, none past 23 of 255), so that few pixels that faint count as none; a changed digit moves dozens of pixels
// by far more, and a changed colour many. The picture it returns has the differing pixels in red over a faded copy of
// the first picture.

export const TOLERANCE = 8
export const FAINT_PIXELS = 12
export const FAINT_DELTA = 32

export type Box = { x: number; y: number; width: number; height: number }
export type Compared = { pixels: number; box: Box | null; size: string; marked: Buffer | null }

export async function comparePictures(page: Page, a: Buffer, b: Buffer): Promise<Compared> {
  if (a.equals(b)) return { pixels: 0, box: null, size: '', marked: null }
  const out = await page.evaluate(async ({ a, b, tolerance, faintPixels, faintDelta }) => {
    const load = async (base64: string) => {
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
      const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
      const context = canvas.getContext('2d', { willReadFrequently: true })!
      context.drawImage(bitmap, 0, 0)
      return { width: bitmap.width, height: bitmap.height, data: context.getImageData(0, 0, bitmap.width, bitmap.height) }
    }
    const [one, two] = await Promise.all([load(a), load(b)])
    const width = Math.max(one.width, two.width)
    const height = Math.max(one.height, two.height)
    const size = one.width === two.width && one.height === two.height ? `${width}x${height}` : `${one.width}x${one.height} / ${two.width}x${two.height}`
    const canvas = new OffscreenCanvas(width, height)
    const context = canvas.getContext('2d')!
    const marked = context.createImageData(width, height)
    let pixels = 0
    let strongest = 0
    let left = width, top = height, right = -1, bottom = -1
    const at = (image: typeof one, x: number, y: number) => (x < image.width && y < image.height ? (y * image.width + x) * 4 : -1)
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = at(one, x, y)
        const j = at(two, x, y)
        const p = one.data.data
        const q = two.data.data
        const delta = i < 0 || j < 0 ? 255 : Math.max(Math.abs(p[i] - q[j]), Math.abs(p[i + 1] - q[j + 1]), Math.abs(p[i + 2] - q[j + 2]))
        const differs = delta > tolerance
        if (differs) strongest = Math.max(strongest, delta)
        const k = (y * width + x) * 4
        if (differs) {
          pixels++
          left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y)
          marked.data[k] = 255; marked.data[k + 1] = 0; marked.data[k + 2] = 0; marked.data[k + 3] = 255
        } else {
          const grey = (p[i] + p[i + 1] + p[i + 2]) / 3
          marked.data[k] = marked.data[k + 1] = marked.data[k + 2] = 128 + grey / 4
          marked.data[k + 3] = 255
        }
      }
    }
    if (pixels === 0 || (pixels <= faintPixels && strongest <= faintDelta)) return { pixels: 0, box: null, size, marked: null }
    context.putImageData(marked, 0, 0)
    const blob = await canvas.convertToBlob({ type: 'image/png' })
    const buffer = new Uint8Array(await blob.arrayBuffer())
    let text = ''
    for (let n = 0; n < buffer.length; n += 32768) text += String.fromCharCode(...buffer.subarray(n, n + 32768))
    return { pixels, box: { x: left, y: top, width: right - left + 1, height: bottom - top + 1 }, size, marked: btoa(text) }
  }, { a: a.toString('base64'), b: b.toString('base64'), tolerance: TOLERANCE, faintPixels: FAINT_PIXELS, faintDelta: FAINT_DELTA })
  return { ...out, marked: out.marked ? Buffer.from(out.marked, 'base64') : null }
}

// A screen change a PR means to make: which screens, why, and the PR. A rule with no reason or PR is refused; the file's
// changes show in the diff of whichever PR adds to it. A rule with `within`, a CSS selector, keeps the change to that
// element: it is covered in both pictures, as a mask covers one, and the rest of the screen is compared. A rule without
// it takes the whole screen.
export type IntendedRule = { screen: string; within?: string; why: string; pr: string }
const compiledIntended = (rules: IntendedRule[]) => rules.map((r) => {
  if (!r.why?.trim() || !r.pr?.trim()) throw new Error(`an intended change needs a reason and a PR: ${JSON.stringify(r)}`)
  if (r.within !== undefined && !r.within.trim()) throw new Error(`an intended change with no element to keep to: ${JSON.stringify(r)}`)
  return { rule: r, screen: new RegExp(r.screen) }
})
export function compileIntended(rules: IntendedRule[]): (screen: string) => IntendedRule | null {
  const compiled = compiledIntended(rules).filter((c) => c.rule.within === undefined)
  return (screen) => compiled.find((c) => c.screen.test(screen))?.rule ?? null
}

// The elements of a screen that its rules with `within` cover.
export function intendedWithin(rules: IntendedRule[]): (screen: string) => string[] {
  const compiled = compiledIntended(rules)
  return (screen) => compiled.flatMap((c) => (c.rule.within !== undefined && c.screen.test(screen) ? [c.rule.within] : []))
}

// A covered element is covered where either build has it
// (the box of the old one and the new one joined), so a change in its size is not read as a change of the screen. The
// boxes of the two builds' elements are joined by their order in the list the selector found, which is right only when
// both builds found the same elements: with a different count the order says nothing about which is which, so every
// box of both builds is kept as it is (and drawn on both pages). A box of null is an element that is not drawn.
export function mergeBoxes(old: (Box | null)[], fresh: (Box | null)[]): Box[] {
  const whole = (one: Box): Box => {
    const [left, top] = [Math.floor(one.x), Math.floor(one.y)]
    return { x: left, y: top, width: Math.ceil(one.x + one.width) - left, height: Math.ceil(one.y + one.height) - top }
  }
  if (old.length !== fresh.length) return [...old, ...fresh].filter((b): b is Box => b !== null).map(whole)
  const out: Box[] = []
  for (let i = 0; i < old.length; i++) {
    const [a, b] = [old[i], fresh[i]]
    if (a && b) {
      const left = Math.floor(Math.min(a.x, b.x)), top = Math.floor(Math.min(a.y, b.y))
      const right = Math.ceil(Math.max(a.x + a.width, b.x + b.width)), bottom = Math.ceil(Math.max(a.y + a.height, b.y + b.height))
      out.push({ x: left, y: top, width: right - left, height: bottom - top })
    } else if (a || b) {
      out.push(whole((a ?? b)!))
    }
  }
  return out
}

// Whether a screen's text says it is still reading: a line with "Loading", "Reading" or "Switching to" and its dots.
// A picture of such a screen is no picture of what it shows, so the page is waited for and not compared before.
export function saysLoading(text: string): boolean {
  return /\b(Loading|Reading|Switching to)\b[^\n]{0,60}(\.\.\.|\u2026)/.test(text)
}

// The boxes of every element a selector finds, taken in one step at that moment. A box asked of each element on its own
// (locator.all() then boundingBox()) waits for one that a redraw removed in between, until the timeout. null is an
// element with no box (not displayed); an element that is not there at that moment is not in the list.
export function boxesOf(page: Page, selector: string): Promise<(Box | null)[]> {
  return page.locator(selector).evaluateAll((els) => els.map((e) => {
    if ((e as HTMLElement).getClientRects().length === 0) return null
    const r = e.getBoundingClientRect()
    return { x: r.x, y: r.y, width: r.width, height: r.height }
  }))
}
