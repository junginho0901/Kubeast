// Footer buttons of ModalFrame windows: one height and shape for every
// create, edit and confirm window.
const FOOTER = 'btn h-9 text-sm disabled:opacity-50 disabled:cursor-not-allowed inline-flex items-center justify-center gap-2'
export const modalButton = {
  cancel: `btn-secondary ${FOOTER} hit-area-40`,
  primary: `btn-primary ${FOOTER}`,
  danger: `btn-danger ${FOOTER}`,
}

// Height of the YAML editor in a create window: as tall as the text (12px
// font ≈ 18px a line, plus padding), between a floor that keeps it usable
// and a cap that keeps the window on a 900px screen (re-QA #53 / #58 — the
// fixed 460px left most of it empty for a short example). On a lower screen
// the window shortens it (ResourceYamlCreateDialog).
export const YAML_EDITOR_MIN = 240
export const YAML_EDITOR_MAX = 560

export function yamlEditorHeight(text: string): number {
  const lines = text.split('\n').length
  return Math.min(YAML_EDITOR_MAX, Math.max(YAML_EDITOR_MIN, lines * 18 + 24))
}
