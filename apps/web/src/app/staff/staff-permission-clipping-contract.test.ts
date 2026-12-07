import { readUiSource as readFileSync } from '../../../scripts/test-ui-source.mjs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const directory = dirname(fileURLToPath(import.meta.url))
const staffSource = readFileSync(join(directory, 'page.tsx'), 'utf8')

// 固定幅・固定バー・固定文言・リンク風p要素の再侵入を防ぐ否定監視と、
// happy-domで測れないレスポンシブCSSクラス指定を確認する。
describe('権限詳細の設定欄と保存バーの禁止パターン監視', () => {
  it('全幅固定グリッド・固定列幅を使わない', () => {
    expect(staffSource).not.toContain("gridTemplateColumns: 'minmax(0, 1fr) 390px'")
    expect(staffSource).not.toContain('repeat(3, 140px)')
    expect(staffSource).not.toContain('1.45fr repeat(3, 140px) 1.2fr')
  })

  it('保存バーへ画面独自の固定座標・固定高さを置かない', () => {
    expect(staffSource).not.toContain('var(--sidebar-width')
    expect(staffSource).not.toContain('fixed inset-x-0 bottom-0')
    expect(staffSource).not.toContain('height: 72')
  })

  it('固定人数文言やリンク風p要素を置かない', () => {
    expect(staffSource).not.toContain('サイドメニューに出るのは4項目')
    expect(staffSource).not.toContain("'2人', 'すべての設定と操作'")
    expect(staffSource).not.toContain("'4人', '配信と日々の運用'")
    expect(staffSource).not.toContain('<p className="font-bold text-action">→')
  })
})
