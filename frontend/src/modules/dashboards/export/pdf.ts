// A one-page PDF that holds one picture, written here (no package): the page is the picture's size, the picture is a
// JPEG stored as it is (DCTDecode), so the file is the JPEG's bytes inside the PDF's few fixed objects. What the PDF
// shows is the picture of what was already drawn; no text layer is made and nothing is read from the server.

import { groundOf } from './ground'
import { drawElement } from './png'

/** A PDF point is 1/72 inch; a screen pixel is taken as 1/96 inch. */
const POINT_PER_PIXEL = 0.75

const ascii = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff)

function pdfString(s: string): string {
  const safe = s.replace(/[^\x20-\x7e]/g, '?')
  return `(${safe.replace(/[\\()]/g, (c) => `\\${c}`)})`
}

/** The PDF for a JPEG of `width` x `height` pixels, titled `title` (ASCII only; the rest becomes ?). */
export function pdfOfJpeg(jpeg: Uint8Array, width: number, height: number, title: string): Uint8Array {
  const pw = +(width * POINT_PER_PIXEL).toFixed(2)
  const ph = +(height * POINT_PER_PIXEL).toFixed(2)
  const content = `q ${pw} 0 0 ${ph} 0 0 cm /Im0 Do Q`
  const parts: Uint8Array[] = []
  const offsets: number[] = []
  let size = 0
  const put = (b: Uint8Array) => { parts.push(b); size += b.length }
  const obj = (n: number, head: string, stream?: Uint8Array) => {
    offsets[n] = size
    put(ascii(`${n} 0 obj\n${head}\n`))
    if (stream) {
      put(ascii('stream\n'))
      put(stream)
      put(ascii('\nendstream\n'))
    }
    put(ascii('endobj\n'))
  }
  put(ascii('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n'))
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>')
  obj(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>')
  obj(3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pw} ${ph}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`)
  obj(4, `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>`, jpeg)
  obj(5, `<< /Length ${content.length} >>`, ascii(content))
  obj(6, `<< /Title ${pdfString(title)} /Producer (Kubeast) >>`)
  const xref = size
  let table = `xref\n0 7\n0000000000 65535 f \n`
  for (let n = 1; n <= 6; n++) table += `${String(offsets[n]).padStart(10, '0')} 00000 n \n`
  table += `trailer\n<< /Size 7 /Root 1 0 R /Info 6 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  put(ascii(table))
  const out = new Uint8Array(size)
  let at = 0
  for (const p of parts) { out.set(p, at); at += p.length }
  return out
}

/** The element as a one-page PDF file; null when it has no size to draw. */
export async function pdfOfElement(el: HTMLElement, title: string, ground = groundOf(el), want = typeof window === 'undefined' ? 1 : window.devicePixelRatio): Promise<Blob | null> {
  const canvas = await drawElement(el, ground, want)
  if (!canvas) return null
  const jpeg = await new Promise<Blob | null>((ok) => canvas.toBlob((b) => ok(b), 'image/jpeg', 0.92))
  if (!jpeg) return null
  const bytes = new Uint8Array(await jpeg.arrayBuffer())
  return new Blob([pdfOfJpeg(bytes, canvas.width, canvas.height, title) as BlobPart], { type: 'application/pdf' })
}
