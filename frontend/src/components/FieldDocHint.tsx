import { useEffect, useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Info } from 'lucide-react'
import { lookupFieldDoc } from '@/utils/fieldDocs/lookup'
import type { FieldDoc } from '@/utils/fieldDocs/resolve'

// A small mark beside a field's name that shows what Kubernetes says the field is. It is drawn only once the text
// is read, so a field with no description, a kind Kubeast has none for, or descriptions that cannot be fetched have no mark.
// crd: the CustomResourceDefinition's name when the kind is a custom resource (its schema is read as the user).
export function FieldDocHint({ apiVersion, kind, path, crd }: { apiVersion: string; kind: string; path: string; crd?: string }) {
  const { t } = useTranslation()
  const [doc, setDoc] = useState<FieldDoc | null>(null)
  const [open, setOpen] = useState(false)
  const id = useId()
  useEffect(() => {
    let live = true
    setDoc(null)
    void lookupFieldDoc(apiVersion, kind, path.split('.'), crd).then((d) => {
      if (live) setDoc(d)
    })
    return () => { live = false }
  }, [apiVersion, kind, path, crd])
  if (!doc) return null
  return (
    <span className="relative ml-1 -mr-1 inline-flex align-middle" onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}>
      <button
        type="button"
        className="inline-flex h-4 w-4 items-center justify-center rounded-full text-slate-400 hover:text-ink focus-visible:outline-2 focus-visible:outline-primary-400 hit-area-40"
        aria-label={t('fieldDocs.about', { defaultValue: 'About {{field}}', field: path.split('.').pop() })}
        aria-describedby={open ? id : undefined}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={(e) => { if (e.key === 'Escape' && open) { e.stopPropagation(); setOpen(false) } }}
        data-testid="field-doc-hint"
      >
        <Info className="h-3 w-3" aria-hidden="true" />
      </button>
      {open && (
        <span id={id} role="tooltip" className="absolute left-5 top-0 z-30 w-72 max-w-[70vw] rounded-lg border border-hairline bg-slate-800 p-2 text-xs font-normal text-slate-200 shadow-xl whitespace-pre-line" data-testid="field-doc-text">
          {doc.text}
          <span className="mt-1 block text-slate-400">
            {doc.crd
              ? t('fieldDocs.crd', { defaultValue: 'From the CRD {{name}}', name: doc.crd })
              : t('fieldDocs.version', { defaultValue: 'Kubernetes v{{version}} documentation', version: doc.version })}
          </span>
        </span>
      )}
    </span>
  )
}
