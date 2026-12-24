import { useTranslation } from 'react-i18next'
import { accentOf, baseColorMode, modeFor, setColorMode, useColorMode } from '@/utils/colorMode'

const BRIGHTNESS = [['default', 'Default'], ['dark', 'Dark'], ['light', 'Light'], ['hc', 'High contrast']] as const
const POINT = [['blue', 'Blue'], ['carrot', 'Carrot'], ['green', 'Green']] as const

// The colour mode as two choices, brightness and point colour, stored as one mode (utils/colorMode).
export default function ColorModePicker() {
  const { t } = useTranslation()
  const mode = useColorMode()
  const brightness = baseColorMode(mode)
  const point = accentOf(mode) ?? 'blue'
  const fixed = brightness === 'default' || brightness === 'hc'
  const title = t('account.colorMode.title', { defaultValue: 'Color mode' })
  return (
    <div className="flex min-w-0 flex-col items-start gap-2" data-testid="color-mode-picker">
      <div role="radiogroup" aria-label={t('account.colorMode.brightness', { defaultValue: 'Brightness' })} className="seg max-w-full">
        {BRIGHTNESS.map(([value, name]) => (
          <button key={value} type="button" role="radio" aria-checked={brightness === value} data-testid={`color-mode-${value}`} onClick={() => setColorMode(modeFor(value, point))}>
            {t(`account.colorMode.${value}`, { defaultValue: name })}
          </button>
        ))}
      </div>
      <div role="radiogroup" aria-label={`${title}: ${t('account.colorMode.point', { defaultValue: 'Point color' })}`} className="seg max-w-full">
        {POINT.map(([value, name]) => (
          <button key={value} type="button" role="radio" className="disabled:opacity-50" aria-checked={point === value} disabled={fixed} data-testid={`color-point-${value}`} onClick={() => setColorMode(modeFor(brightness, value))}>
            {t(`account.colorMode.${value}`, { defaultValue: name })}
          </button>
        ))}
      </div>
      {fixed && (
        <p className="text-xs text-slate-400" data-testid="color-point-fixed">
          {t('account.colorMode.pointFixed', { defaultValue: 'Default and High contrast keep blue. Choose Dark or Light for another point color.' })}
        </p>
      )}
    </div>
  )
}
