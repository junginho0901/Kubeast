// The "Fix" button of the Rules tab hands its text to the AI Chat screen's input box through the router state and sends
// nothing: a change to the rule goes through that chat's approval card.
export const fixHandoff = (draft: string): [string, { state: { draft: string } }] => ['/ai-chat', { state: { draft } }]
