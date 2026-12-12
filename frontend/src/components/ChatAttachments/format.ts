// A file's size as the chat's chips write it, the server's marker lines' way (B, KB rounded, MB to a tenth).
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
}

// the letters a chip keeps in view before a file's extension (FileName)
const TAIL_LETTERS = 4
// a last dot further from the end than this starts no extension (a name with dots in it, not a file type)
const EXTENSION_MAX = 12

// A file's name as a chip cuts it: the start, which gives way, and the last letters with the extension, which stay.
export function splitFileName(name: string): [head: string, tail: string] {
  const dot = name.lastIndexOf('.')
  const extension = dot > 0 && name.length - dot <= EXTENSION_MAX ? name.length - dot : 0
  const at = Math.max(0, name.length - extension - TAIL_LETTERS)
  return [name.slice(0, at), name.slice(at)]
}
