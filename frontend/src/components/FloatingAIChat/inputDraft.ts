/** What the input box holds once a draft asked for from outside comes: an empty box takes it, a box with text takes it on a new line. */
export const withDraft = (now: string, draft: string): string => (now.trim() ? `${now}\n${draft}` : draft)
