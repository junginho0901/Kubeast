import { mount, type FakeNode, type Mounted } from '@/testing/renderTest'
import { act, createElement } from 'react'
import { describe, expect, it } from 'vitest'
import { useSnackbar, type SnackbarApi } from './snackbarContext'

let api: SnackbarApi
function Grab() {
  api = useSnackbar()
  return null
}
const region = (m: Mounted) => m.findAll((n) => m.props(n).className === 'snackbar-region')[0]
const call = async (m: Mounted, n: FakeNode, name: string, e?: unknown) => {
  await act(async () => { (m.props(n)[name] as (e?: unknown) => void)(e) })
}
const show = async (message: string, tone?: 'critical') => {
  await act(async () => { api.show({ message, tone, testId: message }) })
}

describe('the snackbar under the pointer', () => {
  it('is not replaced by a new failure, which is said at once', async () => {
    const m = await mount(createElement(Grab))
    await show('first')
    await call(m, region(m), 'onMouseEnter')
    await show('broke', 'critical')
    expect(m.find('first')).not.toBeNull()
    expect(m.find('broke')).toBeNull()
    expect(m.findAll((n) => n.attributes.role === 'alert')[0].textContent).toBe('broke')
    await m.unmount()
  })

  it('sends the focus back once, not again for a later bar', async () => {
    const m = await mount(createElement(Grab))
    let back = 0
    const outside = { isConnected: true, focus: () => { back++ } }
    const doc = document as unknown as { activeElement: unknown; addEventListener: unknown }
    for (const word of ['one', 'two']) {
      await show(word, 'critical')
      const bar = region(m)
      if (word === 'one') await call(m, bar, 'onFocus', { relatedTarget: outside, currentTarget: bar })
      doc.activeElement = bar
      const close = m.findAll((n) => m.props(n).className === 'snackbar-close hit-area-40')[0]
      await m.click(close)
      await act(async () => { await new Promise((r) => setTimeout(r, 400)) })
      doc.activeElement = null
    }
    expect(back).toBe(1)
    await m.unmount()
  })

  it('keeps the held failure as it is when the same words come again, and says them again', async () => {
    const m = await mount(createElement(Grab))
    await show('broke', 'critical')
    await call(m, region(m), 'onMouseEnter')
    const bar = m.find('broke')
    const said = () => m.findAll((n) => n.attributes.role === 'alert')[0].childNodes
    const before = said()[0]
    await show('broke', 'critical')
    expect(m.find('broke')).toBe(bar)
    expect(said()).toHaveLength(1)
    expect(said()[0]).not.toBe(before)
    await m.unmount()
  })

  it('says both of two failures that come at once', async () => {
    const m = await mount(createElement(Grab))
    await act(async () => {
      api.show({ message: 'one', tone: 'critical' })
      api.show({ message: 'two', tone: 'critical' })
    })
    expect(m.findAll((n) => n.attributes.role === 'alert')[0].childNodes.map((n) => n.textContent)).toEqual(['one', 'two'])
    await m.unmount()
  })

  it('keeps the place to go back to while another app has the window', async () => {
    const m = await mount(createElement(Grab))
    let back = 0
    const outside = { isConnected: true, focus: () => { back++ } }
    const doc = document as unknown as { activeElement: unknown }
    await show('broke', 'critical')
    const bar = region(m)
    await call(m, bar, 'onFocus', { relatedTarget: outside, currentTarget: bar })
    doc.activeElement = bar
    await call(m, bar, 'onBlur', { relatedTarget: null, currentTarget: bar })
    await m.click(m.findAll((n) => m.props(n).className === 'snackbar-close hit-area-40')[0])
    doc.activeElement = null
    expect(back).toBe(1)
    await m.unmount()
  })
})
