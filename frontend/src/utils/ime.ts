/** Whether a key belongs to an input method that is still composing (a Korean or Japanese word). Safari gives the Enter that
 * ends a composition keyCode 229 and isComposing false. */
export function isImeKey(e: { keyCode?: number; isComposing?: boolean; nativeEvent?: { isComposing?: boolean } }): boolean {
  return !!(e.isComposing || e.nativeEvent?.isComposing || e.keyCode === 229)
}
