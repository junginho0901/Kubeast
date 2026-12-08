// In a window's footer, which stays in view while the body scrolls: why the server refused, until the next try or Cancel.
export function SaveFailure({ text }: { text: string }) {
  return <span role="alert" data-testid="save-failure" className="text-red-300 break-words">{text}</span>
}
