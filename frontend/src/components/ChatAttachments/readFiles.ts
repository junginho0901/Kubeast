// Reading files picked, pasted or dropped into a chat question (chart ai.attachments): which are taken, an image shrunk
// to imageMaxEdge on its long side in the browser (a screenshot stays PNG, a photo stays JPEG at 0.92, a GIF is its
// first frame as PNG), a text file read as UTF-8, and what is refused with why. The server checks the same again.

import type { AttachmentLimits } from '@/services/api/types'
import { wireBytes, type PendingAttachment } from '@/services/chatAttachments'
import type { AttachmentState } from './state'

export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const
export const TEXT_EXTENSIONS = ['.log', '.txt', '.yaml', '.yml', '.json', '.csv', '.md'] as const
export const ACCEPT = [...IMAGE_TYPES, ...TEXT_EXTENSIONS].join(',')
const MIB = 1024 * 1024
// a PNG still larger than this once shrunk is written as WebP (or JPEG where the browser writes no WebP) at 0.92
export const PNG_REENCODE_BYTES = 3 * MIB
export const QUALITY = 0.92
// what the question's own text and the request's JSON take beside the files
const BODY_MARGIN = 256 * 1024

export type RefusalReason = 'type' | 'imageTooLarge' | 'textTooLarge' | 'notUtf8' | 'tooManyImages' | 'tooManyFiles' | 'request' | 'unreadable' | 'late'

export interface Refusal {
  name: string
  reason: RefusalReason
  values?: Record<string, number>
}

export function kindOf(file: { name: string; type: string }): 'image' | 'text' | null {
  if ((IMAGE_TYPES as readonly string[]).includes(file.type)) return 'image'
  const name = file.name.toLowerCase()
  return TEXT_EXTENSIONS.some((ext) => name.endsWith(ext)) ? 'text' : null
}

// The size an image is drawn at: its long side at most edge, the shape kept; smaller ones as they are.
export function fitWithin(width: number, height: number, edge: number): { width: number; height: number; scaled: boolean } {
  const long = Math.max(width, height)
  if (long <= edge || long <= 0) return { width, height, scaled: false }
  const k = edge / long
  return { width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)), scaled: true }
}

// What an image is written as: 'keep' its own bytes when it needs no shrinking, else the type to draw it into.
export function outputType(type: string, scaled: boolean): 'keep' | 'image/png' | 'image/jpeg' | 'image/webp' {
  if (type === 'image/gif') return 'image/png'
  if (!scaled) return 'keep'
  if (type === 'image/jpeg') return 'image/jpeg'
  if (type === 'image/webp') return 'image/webp'
  return 'image/png'
}

export function base64Of(bytes: Uint8Array): string {
  let out = ''
  const step = 0x8000
  for (let i = 0; i < bytes.length; i += step) out += String.fromCharCode(...bytes.subarray(i, i + step))
  return btoa(out)
}

// The file's text when it is UTF-8 with no NUL, else null; and how many lines it has.
export function textOf(bytes: Uint8Array): { text: string; lines: number } | null {
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return null
  }
  if (text.includes('\u0000')) return null
  if (text.startsWith('﻿')) text = text.slice(1)
  const lines = text === '' ? 0 : text.split('\n').length - (text.endsWith('\n') ? 1 : 0)
  return { text, lines }
}

export interface Shrunk {
  bytes: Uint8Array
  type: string
}

async function blobBytes(blob: Blob): Promise<Uint8Array> {
  return new Uint8Array(await blob.arrayBuffer())
}

function canvasBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality))
}

// Draws the image at its fitted size in the type outputType names; a PNG past PNG_REENCODE_BYTES goes as WebP, or JPEG
// where the browser writes no WebP (toBlob then gives a PNG).
export async function shrinkImage(file: File, edge: number): Promise<Shrunk> {
  const bitmap = await createImageBitmap(file)
  try {
    const fit = fitWithin(bitmap.width, bitmap.height, edge)
    const target = outputType(file.type, fit.scaled)
    if (target === 'keep') return { bytes: await blobBytes(file), type: file.type }
    const canvas = document.createElement('canvas')
    canvas.width = fit.width
    canvas.height = fit.height
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('no 2d canvas')
    ctx.drawImage(bitmap, 0, 0, fit.width, fit.height)
    let blob = await canvasBlob(canvas, target, target === 'image/png' ? undefined : QUALITY)
    if (blob && blob.type === 'image/png' && blob.size > PNG_REENCODE_BYTES) {
      const webp = await canvasBlob(canvas, 'image/webp', QUALITY)
      blob = webp && webp.type === 'image/webp' ? webp : await canvasBlob(canvas, 'image/jpeg', QUALITY)
    }
    if (!blob) throw new Error('the image could not be written')
    return { bytes: await blobBytes(blob), type: blob.type }
  } finally {
    bitmap.close?.()
  }
}

let seq = 0

// Reads the files in order beside what the question already holds: the taken ones as pending files, the others with
// why. shrink is shrinkImage but for tests.
export async function readFiles(
  files: File[],
  limits: AttachmentLimits,
  current: PendingAttachment[],
  shrink: (file: File, edge: number) => Promise<Shrunk> = shrinkImage,
): Promise<{ added: PendingAttachment[]; refused: Refusal[] }> {
  const added: PendingAttachment[] = []
  const refused: Refusal[] = []
  let images = current.filter((a) => a.kind === 'image').length
  let texts = current.length - images
  let body = current.reduce((n, a) => n + wireBytes(a), 0)
  const bodyMax = limits.maxRequestMB * MIB - BODY_MARGIN
  for (const file of files) {
    const name = file.name || (file.type.startsWith('image/') ? 'pasted-image.png' : 'file.txt')
    const kind = kindOf(file)
    if (kind === null) {
      refused.push({ name, reason: 'type' })
      continue
    }
    if (kind === 'image') {
      if (images >= limits.maxImages) {
        refused.push({ name, reason: 'tooManyImages', values: { count: limits.maxImages } })
        continue
      }
      if (file.size > limits.maxImageMB * MIB) {
        refused.push({ name, reason: 'imageTooLarge', values: { mb: limits.maxImageMB } })
        continue
      }
      let shrunk: Shrunk
      try {
        shrunk = await shrink(file, limits.imageMaxEdge)
      } catch {
        refused.push({ name, reason: 'unreadable' })
        continue
      }
      const item: PendingAttachment = {
        id: `a${++seq}`, kind, name, mediaType: shrunk.type, data: base64Of(shrunk.bytes), bytes: shrunk.bytes.length,
      }
      if (body + wireBytes(item) > bodyMax) {
        refused.push({ name, reason: 'request', values: { mb: limits.maxRequestMB } })
        continue
      }
      images += 1
      body += wireBytes(item)
      added.push(item)
      continue
    }
    if (texts >= limits.maxTextFiles) {
      refused.push({ name, reason: 'tooManyFiles', values: { count: limits.maxTextFiles } })
      continue
    }
    if (file.size > limits.maxTextFileMB * MIB) {
      refused.push({ name, reason: 'textTooLarge', values: { mb: limits.maxTextFileMB } })
      continue
    }
    const bytes = new Uint8Array(await file.arrayBuffer())
    const read = textOf(bytes)
    if (!read) {
      refused.push({ name, reason: 'notUtf8' })
      continue
    }
    const item: PendingAttachment = {
      id: `a${++seq}`, kind, name, mediaType: 'text/plain', data: base64Of(bytes), bytes: bytes.length, lines: read.lines,
    }
    if (body + wireBytes(item) > bodyMax) {
      refused.push({ name, reason: 'request', values: { mb: limits.maxRequestMB } })
      continue
    }
    texts += 1
    body += wireBytes(item)
    added.push(item)
  }
  return { added, refused }
}

// The files just read that still fit beside those the question holds now, by the same counts and size as readFiles.
export function stillFits(
  added: PendingAttachment[],
  limits: AttachmentLimits,
  current: PendingAttachment[],
): { added: PendingAttachment[]; refused: Refusal[] } {
  const kept: PendingAttachment[] = []
  const refused: Refusal[] = []
  let images = current.filter((a) => a.kind === 'image').length
  let texts = current.length - images
  let body = current.reduce((n, a) => n + wireBytes(a), 0)
  const bodyMax = limits.maxRequestMB * MIB - BODY_MARGIN
  for (const item of added) {
    const image = item.kind === 'image'
    if (image && images >= limits.maxImages) {
      refused.push({ name: item.name, reason: 'tooManyImages', values: { count: limits.maxImages } })
    } else if (!image && texts >= limits.maxTextFiles) {
      refused.push({ name: item.name, reason: 'tooManyFiles', values: { count: limits.maxTextFiles } })
    } else if (body + wireBytes(item) > bodyMax) {
      refused.push({ name: item.name, reason: 'request', values: { mb: limits.maxRequestMB } })
    } else {
      if (image) images += 1
      else texts += 1
      body += wireBytes(item)
      kept.push(item)
    }
  }
  return { added: kept, refused }
}

// A pick, paste or drop, read after those before it: checked again when read, kept only for the question it was for.
export async function addFiles(
  files: File[],
  limits: AttachmentLimits,
  state: AttachmentState,
  shrink: (file: File, edge: number) => Promise<Shrunk> = shrinkImage,
): Promise<void> {
  if (files.length === 0) return
  const release = state.hold?.(files.map((file) => file.name || 'file'))
  await state.queue(async () => {
    const question = state.question()
    const read = await readFiles(files, limits, state.latest(), shrink)
    if (state.question() !== question) {
      state.setRefusals([...read.refused, ...read.added.map((a): Refusal => ({ name: a.name, reason: 'late' }))])
      return
    }
    const fit = stillFits(read.added, limits, state.latest())
    if (fit.added.length > 0) state.setItems([...state.latest(), ...fit.added])
    state.setRefusals([...read.refused, ...fit.refused])
  }).finally(() => release?.())
}

// The files of a paste or a drop: the clipboard's or the drag's file items.
export function filesOf(data: DataTransfer | null): File[] {
  if (!data) return []
  const out: File[] = []
  for (const item of Array.from(data.items ?? [])) {
    if (item.kind === 'file') {
      const f = item.getAsFile()
      if (f) out.push(f)
    }
  }
  if (out.length === 0 && data.files) out.push(...Array.from(data.files))
  return out
}
