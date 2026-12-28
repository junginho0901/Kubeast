import React from 'react'
import ReactDOM from 'react-dom/client'
import { focusManager, QueryClientProvider } from '@tanstack/react-query'
import App from './App'
import { TitleTooltip } from './components/ui/Tooltip'
import { readTimedOnReturn } from './services/queryDefaults'
import { appQueryClient } from './services/refusedDown'
import { restoreColorMode } from './utils/colorMode'
import { onPreloadError, watchLeaving } from './utils/quietImport'
import './i18n'
import './index.css'

restoreColorMode()

window.addEventListener('unhandledrejection', (e) => {
  if (e.reason?.type === 'cancelation') e.preventDefault()
})

// Route chunks are hashed; a tab opened before a deploy may reference chunks
// that no longer exist. Reload once to pick up the new index.html (not for an import its caller handles: quietImport).
watchLeaving()
window.addEventListener('vite:preloadError', (e) => onPreloadError(e.payload))

const queryClient = appQueryClient()
readTimedOnReturn(queryClient, focusManager)

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
      <TitleTooltip />
    </QueryClientProvider>
  </React.StrictMode>,
)
