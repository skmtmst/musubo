// @vitest-environment happy-dom
import fs from 'node:fs'
import path from 'node:path'
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import HelpTip from '@/components/shared/help-tip'
import SectionHeader from '@/components/shared/section-header'
import FriendTrendTable from '@/components/dashboard/friend-trend-table'

// happy-dom ではCSSモジュールの16px円・28px当たり範囲を計測できないためCSSのみ静的確認を残す。
const SHARED = path.join(__dirname, '..', 'components', 'shared')
const CSS = fs.readFileSync(path.join(SHARED, 'help-tip.module.css'), 'utf8')

afterEach(cleanup)

describe('「？」アイコン・見出し・友だち推移表の実描画契約', () => {
  it('HelpTip は文字の「?」を直書きせずアイコンを描画する', () => {
    const { container } = render(
      React.createElement(HelpTip, { label: '項目の説明' }, '説明の本文'),
    )
    const btn = screen.getByRole('button', { name: '項目の説明' })
    expect(btn.querySelector('svg')).not.toBeNull()
    expect(btn.textContent?.trim()).toBe('')
    expect(container.querySelector('[data-help-mark]')).not.toBeNull()
  })

  it('SectionHeader は題と HelpTip をひとかたまりで描画する', () => {
    const { container } = render(
      React.createElement(SectionHeader, { title: '最近の動き', help: '詳細説明', helpLabel: '最近の動きの説明', wrap: true }),
    )
    expect(container.textContent).toContain('最近の動き')
    expect(screen.getByRole('button', { name: '最近の動きの説明' })).toBeTruthy()
  })

  it('友だち数の推移表には流入元の列と「すべて表示」を置かない', () => {
    const { container } = render(
      React.createElement(FriendTrendTable, {
        trend: [{ date: '2026-12-01', added: 5, blocked: 1, net: 4, cumulative: 100 }] as never,
      }),
    )
    const headers = Array.from(container.querySelectorAll('th')).map((th) => th.textContent ?? '')
    expect(headers.some((h) => h.includes('流入元の内訳'))).toBe(false)
    expect(container.textContent).not.toContain('すべて表示')
  })

  it('16pxの円を28pxの当たりの中に置き、枠と背景は円が持つ', () => {
    const button = CSS.match(/:root \.button\s*\{[^}]*\}/)?.[0]
    const mark = CSS.match(/:root \.mark\s*\{[^}]*\}/)?.[0]
    expect(button).toContain('width: 28px;')
    expect(button).toContain('height: 28px;')
    expect(button).toContain('background: transparent;')
    expect(mark).toContain('width: 16px;')
    expect(mark).toContain('height: 16px;')
    expect(mark).toContain('border: 1.2px solid var(--color-ink-faint);')
    expect(mark).toContain('border-radius: var(--radius-pill);')
    expect(mark).toContain('background: var(--color-canvas);')
  })
})
