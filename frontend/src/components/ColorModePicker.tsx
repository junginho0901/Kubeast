import { useTranslation } from 'react-i18next'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { accentOf, baseColorMode, modeFor, setColorMode, useColorMode } from '@/utils/colorMode'

const BRIGHTNESS = [['default', 'Default'], ['dark', 'Dark'], ['light', 'Light'], ['hc', 'High contrast']] as const
const POINT = [['blue', 'Blueberry'], ['carrot', 'Carrot'], ['green', 'Broccoli']] as const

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
      <SegmentedControl
        semantics="radio"
        aria-label={t('account.colorMode.brightness', { defaultValue: 'Brightness' })}
        className="max-w-full"
        value={brightness}
        onValueChange={(value) => setColorMode(modeFor(value, point))}
        options={BRIGHTNESS.map(([value, name]) => ({ value, label: t(`account.colorMode.${value}`, { defaultValue: name }), testId: `color-mode-${value}` }))}
      />
      <SegmentedControl
        semantics="radio"
        aria-label={`${title}: ${t('account.colorMode.point', { defaultValue: 'Point color' })}`}
        className="max-w-full"
        value={point}
        disabled={fixed}
        onValueChange={(value) => setColorMode(modeFor(brightness, value))}
        options={POINT.map(([value, name]) => ({ value, label: t(`account.colorMode.${value}`, { defaultValue: name }), testId: `color-point-${value}` }))}
      />
      {fixed && (
        <p className="text-xs text-fg-neutral-muted" data-testid="color-point-fixed">
          {t('account.colorMode.pointFixed', { defaultValue: 'Default and High contrast always use Blueberry. Choose Dark or Light for another point color.' })}
        </p>
      )}
    </div>
  )
}
