// Sets the colour mode before the first paint (src/utils/colorMode.ts keeps it after that). A file, not an inline
// script: the gateway's CSP allows scripts from 'self' only. A stored choice wins, "default" too; with none the system's
// prefers-contrast: more gives High contrast, also when storage is blocked.
try {
  var mode = localStorage.getItem('kubeast.colorMode')
  if (mode === 'dark' || mode === 'light' || mode === 'hc') document.documentElement.dataset.colorMode = mode
  else if (mode === 'contrast') document.documentElement.dataset.colorMode = 'hc' // 0.8.4's name
  else if (mode !== 'default' && window.matchMedia('(prefers-contrast: more)').matches) document.documentElement.dataset.colorMode = 'hc'
} catch (e) {
  try {
    if (window.matchMedia('(prefers-contrast: more)').matches) document.documentElement.dataset.colorMode = 'hc'
  } catch (e2) {
    /* nothing to follow: the default */
  }
}
