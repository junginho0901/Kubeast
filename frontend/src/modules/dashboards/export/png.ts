// A picture of what a dashboard or a panel already shows, as PNG: the element on the screen is copied, its computed
// look written into the copy, each canvas replaced by the picture the canvas holds now (a canvas panel stays as it is
// drawn), and the copy is drawn through an SVG foreignObject onto a canvas. Nothing is read from the server and no
// query runs; an image that is not inline is left out, so the canvas stays clean and the file leaves no address behind.
// It adds no package: the browser draws it. The ground under it is the screen's own, in the colour mode on (ground.ts).

import { groundOf } from './ground'

/** The longest side and the most pixels one picture may have; a browser's canvas stops near these. */
export const MAX_SIDE = 8192
export const MAX_PIXELS = 33_554_432

/** The scale a picture is drawn at: the wanted one (the screen's pixel ratio), lowered until the picture is within the limits, never under 1 unless the size itself is over them. */
export function fitScale(width: number, height: number, want: number): number {
  if (!(width > 0) || !(height > 0)) return 0
  const w = Number.isFinite(want) && want > 0 ? want : 1
  const bySide = MAX_SIDE / Math.max(width, height)
  const byArea = Math.sqrt(MAX_PIXELS / (width * height))
  return Math.min(w, bySide, byArea)
}

const XML_ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }
export const xmlText = (s: string) => s.replace(/[&<>"]/g, (c) => XML_ENTITIES[c])

/** The SVG document that holds the copied markup (XHTML, serialized) at its size; the browser draws it as an image. */
export function svgDocument(markup: string, width: number, height: number): string {
  const w = Math.ceil(width)
  const h = Math.ceil(height)
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><foreignObject x="0" y="0" width="${w}" height="${h}">${markup}</foreignObject></svg>`
}

/** An address that points outside the page: only data: and the page's own fragment stay. */
export function isOutside(url: string): boolean {
  const u = url.trim().toLowerCase()
  return !(u === '' || u.startsWith('data:') || u.startsWith('#'))
}

/** A style value without the url() parts that point outside the page. */
export function withoutOutsideUrls(value: string): string {
  return value.replace(/url\(\s*(['"]?)(.*?)\1\s*\)/gi, (whole, _q: string, target: string) => (isOutside(target) ? 'none' : whole))
}

const ALWAYS_COPIED = ['display', 'position', 'width', 'height', 'min-width', 'max-width', 'min-height', 'max-height', 'margin', 'padding', 'border', 'border-radius', 'box-sizing', 'color', 'background-color', 'background-image', 'font', 'line-height', 'letter-spacing', 'text-align', 'text-decoration', 'white-space', 'overflow', 'opacity', 'flex', 'flex-direction', 'flex-wrap', 'align-items', 'justify-content', 'gap', 'grid-template-columns', 'grid-template-rows', 'grid-column', 'grid-row', 'transform', 'top', 'left', 'right', 'bottom', 'z-index', 'fill', 'stroke', 'stroke-width', 'stroke-dasharray', 'stroke-linecap', 'stroke-linejoin', 'paint-order', 'fill-opacity', 'stroke-opacity', 'vertical-align', 'text-overflow', 'overflow-wrap', 'word-break']

function writeLook(from: Element, to: Element): void {
  const css = getComputedStyle(from)
  let text = ''
  for (const p of ALWAYS_COPIED) {
    const v = css.getPropertyValue(p)
    if (v) text += `${p}:${withoutOutsideUrls(v)};`
  }
  to.setAttribute('style', text)
  to.removeAttribute('class')
}

function copyTree(from: Element, to: Element): void {
  writeLook(from, to)
  if (from instanceof HTMLCanvasElement) return
  const a = Array.from(from.children)
  const b = Array.from(to.children)
  for (let i = 0; i < a.length; i++) copyTree(a[i], b[i])
}

function dropScriptsAndOutside(root: Element): void {
  for (const el of Array.from(root.querySelectorAll('script, iframe, object, embed, link, style, video, audio'))) el.remove()
  for (const el of [root, ...Array.from(root.querySelectorAll('*'))]) {
    for (const name of Array.from(el.getAttributeNames())) {
      const v = el.getAttribute(name) ?? ''
      if (name.startsWith('on')) el.removeAttribute(name)
      else if ((name === 'src' || name === 'href' || name === 'xlink:href' || name === 'poster' || name === 'srcset') && isOutside(v)) el.removeAttribute(name)
    }
  }
}

/** The element as XHTML markup that carries its look and its canvases' pictures, and the size it is drawn at. */
export function copyOfElement(el: HTMLElement): { markup: string; width: number; height: number } {
  const box = el.getBoundingClientRect()
  const width = Math.ceil(box.width)
  const height = Math.ceil(box.height)
  const copy = el.cloneNode(true) as HTMLElement
  copyTree(el, copy)
  const canvases = Array.from(el.querySelectorAll('canvas'))
  const copies = Array.from(copy.querySelectorAll('canvas'))
  canvases.forEach((c, i) => {
    const img = document.createElement('img')
    try {
      img.setAttribute('src', c.toDataURL('image/png'))
    } catch {
      // a canvas that cannot be read stays an empty image
    }
    img.setAttribute('style', copies[i].getAttribute('style') ?? '')
    img.setAttribute('width', String(c.clientWidth || c.width))
    img.setAttribute('height', String(c.clientHeight || c.height))
    copies[i].replaceWith(img)
  })
  dropScriptsAndOutside(copy)
  const own = copy.getAttribute('style') ?? ''
  copy.setAttribute('style', `${own}margin:0;`)
  copy.setAttribute('xmlns', 'http://www.w3.org/1999/xhtml')
  return { markup: new XMLSerializer().serializeToString(copy), width, height }
}

/** A canvas holding the element's picture on a ground colour, at `want` times its size (lowered to the limits). Null when the element has no size. */
export async function drawElement(el: HTMLElement, ground: string, want: number): Promise<HTMLCanvasElement | null> {
  const { markup, width, height } = copyOfElement(el)
  const scale = fitScale(width, height, want)
  if (scale <= 0) return null
  const svg = svgDocument(markup, width, height)
  const img = new Image()
  img.decoding = 'async'
  const loaded = new Promise<void>((ok, fail) => {
    img.onload = () => ok()
    img.onerror = () => fail(new Error('the picture could not be drawn'))
  })
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
  await loaded
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.floor(width * scale))
  canvas.height = Math.max(1, Math.floor(height * scale))
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.fillStyle = ground
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
  return canvas
}

/** The element as a PNG file; null when it has no size to draw. */
export async function pngOfElement(el: HTMLElement, ground = groundOf(el), want = typeof window === 'undefined' ? 1 : window.devicePixelRatio): Promise<Blob | null> {
  const canvas = await drawElement(el, ground, want)
  if (!canvas) return null
  return new Promise((ok) => canvas.toBlob((b) => ok(b), 'image/png'))
}
