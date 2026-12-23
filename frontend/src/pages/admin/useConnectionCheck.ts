import { useState } from 'react'

// "Check connection" of one of a cluster's stores. The server reads the saved settings only, so with a value of the store
// typed and not saved nothing is sent and the answer is 'unsaved'. `fields` names what the store's fields hold now: an
// answer belongs to the fields it was asked for and goes away once they change.

export function useConnectionCheck<T>(fields: string, unsaved: boolean, read: () => Promise<T>, failed: (e: unknown) => T) {
  const [held, setHeld] = useState<{ fields: string; answer: T | 'unsaved' } | null>(null)
  const [checking, setChecking] = useState(false)
  if (held && held.fields !== fields) setHeld(null)

  const check = async () => {
    if (unsaved) {
      setHeld({ fields, answer: 'unsaved' })
      return
    }
    setChecking(true)
    setHeld(null)
    try {
      setHeld({ fields, answer: await read() })
    } catch (e: unknown) {
      setHeld({ fields, answer: failed(e) })
    } finally {
      setChecking(false)
    }
  }

  return { answer: held?.fields === fields ? held.answer : null, checking, check }
}
