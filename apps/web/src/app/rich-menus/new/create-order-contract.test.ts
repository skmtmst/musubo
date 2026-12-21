import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// 出す順番のCSS間隔・文字サイズ・色指定はhappy-domで計算できないためスタイルシートを直接検査する。
const CSS = readFileSync(new URL('./create-v8.module.css', import.meta.url), 'utf8')

function block(selector: string): string {
  const at = CSS.indexOf(selector)
  if (at < 0) throw new Error(`missing ${selector}`)
  return CSS.slice(at, CSS.indexOf('}', at))
}

describe('リッチメニュー作成の出す順番スタイル（OxEMM）', () => {
  it('行の間は 6、自分の行の枠は濃い緑', () => {
    expect(block('.orderList {')).toContain('gap: 6px')
    expect(block('.orderRowSelf {')).toContain('var(--color-accent-deep)')
  })

  it('順番の数字は丸い札にせず裸の 13px 太字', () => {
    const num = block('.orderNum {')
    expect(num).toContain('font-size: 13px')
    expect(num).not.toContain('border-radius')
    expect(num).not.toContain('background')
    expect(block('.orderRowSelf .orderNum {')).toContain('var(--color-accent-deep)')
  })

  it('「トークを開いたとき」の前の短い字は太字にしない', () => {
    expect(block('.segLabelPlain {')).not.toMatch(/font-weight:\s*(?:600|700|bold)/)
  })
})
