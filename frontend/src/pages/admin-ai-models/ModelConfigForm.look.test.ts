import { describe, expect, it } from 'vitest'
import en from '@/i18n/locales/en.json'
import ko from '@/i18n/locales/ko.json'
import source from './ModelConfigForm.tsx?raw'

// The edit form under a model card keeps its small buttons and takes the console's shared colours.
const buttonOf = (onClick: string) => {
  const start = source.indexOf(`onClick={${onClick}}`, source.indexOf('{!inModal && <div className="ml-auto flex gap-2">'))
  const from = source.lastIndexOf('<ActionButton', start)
  return source.slice(from, source.indexOf('</ActionButton>', start))
}

describe('the edit form under a model card', () => {
  it('draws Update as the main button at its small size', () => {
    const update = buttonOf('handleSubmit')
    expect(update).toContain('variant="brandSolid"')
    expect(update).toContain('size="xsmall"')
    expect(update).toContain('disabled={isSaving || !formName || !formModel || !!unavailableReason || !!baseUrlProblem || keyEnvMissing || keyEnvRefused || headersProblem}')
  })

  it('draws Cancel as the shared secondary button, no taller than Update', () => {
    const cancel = buttonOf('resetForm')
    expect(cancel).toContain('size="xsmall"')
    expect(cancel).not.toContain('variant=')
  })

  it('ends the two model list notes with a full stop in both languages and in its defaults', () => {
    for (const cat of [en, ko]) {
      expect(cat.admin.aiModels.modelsBuiltIn).toMatch(/\.$/)
      expect(cat.admin.aiModels.modelsNoList).toMatch(/\.$/)
    }
    expect(source).toContain(`tr('admin.aiModels.modelsBuiltIn', '${en.admin.aiModels.modelsBuiltIn.replace("'", "\\'")}')`)
    expect(source).toContain(`tr('admin.aiModels.modelsNoList', '${en.admin.aiModels.modelsNoList}')`)
  })

  it("keeps its title's icon in the neutral icon tone", () => {
    expect(source).toContain('<Pencil className="h-3.5 w-3.5 text-fg-neutral-muted" />')
    expect(source).toContain('<Plus className="h-3.5 w-3.5 text-fg-neutral-muted" />')
  })
})
