// a reason that another sentence follows ends as one: the server's and the client's mostly have no full stop
export const asSentence = (reason: string) => (/[.!?。…]$/.test(reason.trim()) ? reason.trim() : `${reason.trim()}.`)
