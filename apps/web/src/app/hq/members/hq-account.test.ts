import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// happy-dom ではCSSモジュールの固定幅240px・行高40pxを計測できないためCSSのみ静的確認を残す。
const menuCss = readFileSync(new URL('../../../components/hq/account-menu.module.css', import.meta.url), 'utf8')

describe('統括の左下アカウントメニュー寸法', () => {
  it('開いたメニューは幅240で固定し、行の高さは40', () => {
    expect(menuCss).toContain('width: 240px')
    expect(menuCss).toContain('height: 40px')
  })
})
