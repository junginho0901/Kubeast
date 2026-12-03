import { splitFileName } from './format'

// A file's name in a chat chip. A long one is cut in its middle: the start gives way and the last letters with the
// extension stay in view. The whole name stays the chip's text, which a screen reader reads, and its tooltip.
export function FileName({ name }: { name: string }) {
  const [head, tail] = splitFileName(name)
  return (
    <span className="flex min-w-0 max-w-[16rem]" title={name} data-testid="chat-file-name">
      {head && <span className="overflow-hidden text-ellipsis whitespace-pre">{head}</span>}
      <span className="shrink-0 whitespace-pre">{tail}</span>
    </span>
  )
}
