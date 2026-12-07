import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const REMOVED_CLASSES: Array<[string, string[]]> = [
  ['src/components/shared/customer-info-panel.module.css', ['action']],
  ['src/components/shared/entity-picker.module.css', ['createLink']],
  ['src/components/shared/tap-action-field.module.css', ['liffLink']],
  ['src/v8/analytics/analytics.module.css', ['more']],
  ['src/v8/booking-staff/shifts.module.css', ['stateLink']],
  ['src/v8/broadcast-detail/detail.module.css', ['secLink']],
  ['src/v8/broadcasts/quick-send.module.css', ['detailLink']],
  ['src/v8/friend-detail/detail.module.css', ['groupLink', 'secLink']],
  ['src/v8/mileage/mileage.module.css', ['backLink']],
  ['src/v8/settings/emergency/screen.module.css', ['bannerLink']],
]

describe('TextLink 置き換え後の未使用 CSS クラスを残さない', () => {
  it('置き換えで使われなくなったクラス宣言が各 CSS モジュールに存在しない', () => {
    for (const [relativePath, classNames] of REMOVED_CLASSES) {
      const css = readFileSync(resolve(process.cwd(), relativePath), 'utf8')
      for (const name of classNames) {
        expect(css).not.toMatch(new RegExp(`\\.${name}(?![A-Za-z0-9_-])`))
      }
    }
  })
})
