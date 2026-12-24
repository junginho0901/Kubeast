import { createElement, type ReactElement } from 'react'
import * as server from 'react-dom/server'
import { SnackbarContext } from '@/components/ui/snackbarContext'

// react-dom/server with the snackbar a screen gets from App. A server render runs no effect, so nothing is ever shown;
// the value holds no state, so a test that reads useState by the order of its calls counts the same.
const quiet = { show: () => 0, dismiss: () => {}, clear: () => {} }
const provided = (el: ReactElement) => createElement(SnackbarContext.Provider, { value: quiet }, el)

export const renderToStaticMarkup = (el: ReactElement) => server.renderToStaticMarkup(provided(el))
export const renderToString = (el: ReactElement) => server.renderToString(provided(el))
