// What the metrics store's registration leaves out of numbers the server or a range read gave: the server's words.
export function StoreWarnings({ warnings }: { warnings?: string[] }) {
  return <>{(warnings ?? []).slice(0, 2).map((w) => <p key={w} className="text-xs text-fg-neutral-muted" data-testid="store-warnings">{w}</p>)}</>
}
