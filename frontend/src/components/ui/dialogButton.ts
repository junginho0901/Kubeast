// Footer buttons of ModalFrame windows: one height and shape for every
// create, edit and confirm window.
const FOOTER = 'btn h-9 text-sm disabled:opacity-50 disabled:cursor-not-allowed inline-flex items-center justify-center gap-2'
export const modalButton = {
  cancel: `btn-secondary ${FOOTER} hit-area-40`,
  primary: `btn-primary ${FOOTER}`,
  danger: `btn-danger ${FOOTER}`,
}
export { modalButton as dialogButton }
