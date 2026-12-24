/**
 * Eats the click that follows a press: the first press outside an open menu closes it and does nothing else, so a row
 * or button under the pointer is not opened by it. A press that ends in no click (a drag) leaves nothing behind.
 */
export function swallowNextClick(target: Pick<Window, 'addEventListener' | 'removeEventListener'>): void {
  // as an object: Node's EventTarget, which the tests use, does not remove a listener by a bare `true`
  const capture = { capture: true }
  const done = () => {
    target.removeEventListener('mousedown', done, capture)
    target.removeEventListener('dragstart', done, capture)
    target.removeEventListener('click', stop, capture)
    target.removeEventListener('mouseup', up, capture)
  }
  const stop = (e: Event) => {
    e.stopPropagation()
    e.preventDefault()
    done()
  }
  // the click comes in the same task as the mouseup
  const up = () => { setTimeout(done, 0) }
  target.addEventListener('click', stop, capture)
  target.addEventListener('mouseup', up, capture)
  // a dragged link gets no mouseup: the next press or the drag itself ends the watch
  target.addEventListener('mousedown', done, capture)
  target.addEventListener('dragstart', done, capture)
}
