// @vitest-environment happy-dom
import React from 'react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import RichMenuCreateForm from '@/components/rich-menus/rich-menu-create-form'
import { freshRichMenuCreateValue } from '@/components/rich-menus/rich-menu-create-model'

// 描画では測れないCSS数値指定と自前スタイル禁止のみCSS/TSXの否定監視で維持する。
const CSS = readFileSync(join(__dirname, './create-v8.module.css'), 'utf8')
const TSX = readFileSync(join(__dirname, '../../../v8/rich-menus/new/create.tsx'), 'utf8')

function block(selector: string): string {
  const at = CSS.indexOf(selector)
  if (at < 0) throw new Error(`missing ${selector}`)
  return CSS.slice(at, CSS.indexOf('}', at))
}

afterEach(() => {
  cleanup()
})

describe('リッチメニュー作成①の形と画像（JeINq）', () => {
  it('面の分け方は共通部品に任せ、見本SVGの塗りつぶしをnoneに保つ', () => {
    expect(CSS).not.toContain('.layoutThumb {')
    const { container } = render(React.createElement(RichMenuCreateForm, {
      value: freshRichMenuCreateValue(),
      onChange: () => {},
      audienceSetup: true,
    }))
    const svgs = Array.from(container.querySelectorAll('svg'))
    expect(svgs.some((svg) => svg.getAttribute('fill') === 'none' || svg.querySelector('[fill="none"]') !== null)).toBe(true)
  })

  it('画像の文の間は8・合えば濃い緑・作り方は文字だけ', () => {
    expect(block('.imageMeta {')).toContain('gap: 8px')
    expect(block('.imageMetaOk {')).toContain('var(--color-accent-deep)')
    expect(block('.guideLink {')).toContain('background: transparent')
  })

  it('右の箱と題は共通部品に任せ、画面独自の箱スタイルを置かない', () => {
    expect(TSX).not.toContain('styles.railTitle')
    expect(TSX).not.toContain('styles.summaryList')
    expect(TSX).not.toContain('styles.summaryRow')
    expect(TSX).not.toContain('styles.factList')
    expect(TSX).not.toContain('styles.railGoLink')
    expect(CSS).not.toContain('.railTitle {')
    expect(CSS).not.toContain('.summaryList {')
    expect(CSS).not.toContain('.factList {')
  })
})
