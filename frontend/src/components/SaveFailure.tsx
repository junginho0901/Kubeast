// In a window's footer, which stays in view while the body scrolls: why the server refused, until the next try or Cancel.
export function SaveFailure({ text, testId = 'save-failure' }: { text: string; testId?: string }) {
  return <span role="alert" data-testid={testId} className="text-fg-critical-contrast break-words">{text}</span>
}
